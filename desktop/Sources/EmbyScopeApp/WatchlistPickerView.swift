import SwiftUI
import EmbyScopeCore

private struct PickFilters: Equatable {
  var type = ""
  var genre = ""
  var minMinutes = ""
  var maxMinutes = ""
  var minYear = ""
  var maxYear = ""
  var minRating = ""
  var available = true
  var query: [String: String] {
    ["type": type, "genre": genre, "minMinutes": minMinutes, "maxMinutes": maxMinutes,
     "minYear": minYear, "maxYear": maxYear, "minRating": minRating, "available": String(available)]
  }
}

struct WatchlistPickerView: View {
  @Environment(AppModel.self) private var app
  @State private var filters = PickFilters()
  @State private var result: WatchlistPick?
  @State private var genres: [String] = []
  @State private var exclude = ""
  @State private var error: String?
  private var request: [String: String] {
    var query = filters.query
    query["exclude"] = exclude
    query["revision"] = String(app.watchlist.revision)
    return query
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 22) {
      HStack {
        SectionTitle(title: "智能选片", subtitle: "从整个待看片单中随机选一部，符合条件的同一作品只参与一次")
        Spacer()
        Button("管理待看片单") { app.navigate(to: .watchlist) }
      }
      ScrollView {
        HStack(alignment: .top, spacing: 22) {
          controls.frame(width: 286)
          VStack(alignment: .leading, spacing: 20) {
            if let error { Text(error).foregroundStyle(Theme.accent) }
            else if let result {
              HStack {
                Text("片单 \(result.total) 条 · 符合条件 \(result.count) 部").font(.callout).foregroundStyle(Theme.secondary)
                Spacer()
                if let choice = result.choice {
                  Button("换一部", systemImage: "shuffle") { exclude = choice.id }
                    .buttonStyle(GoldButton()).disabled(result.count < 2)
                }
              }
              if let choice = result.choice {
                recommendation(choice)
              } else {
                EmptyState(title: result.total == 0 ? "待看片单还是空的" : "暂时没有符合条件的作品",
                           message: result.total == 0 ? "先记下几部想看的作品，再回来选片。" : "试试放宽条件，或取消「仅选已确认收录」。")
              }
            } else { ProgressView("正在选片…").frame(maxWidth: .infinity, minHeight: 220) }
          }.padding(22).frame(maxWidth: .infinity, minHeight: 420, alignment: .topLeading)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 16))
        }
      }
    }.padding(28)
      .onChange(of: filters) { exclude = "" }
      .task(id: request) {
        guard let client = app.client else { return }
        error = nil; result = nil
        do {
          try await Task.sleep(for: .milliseconds(230))
          let value: WatchlistPick = try await client.get("api/viewing/pick", query: request)
          guard !Task.isCancelled else { return }
          result = value; genres = value.genres
        } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
      }
  }

  private var controls: some View {
    VStack(alignment: .leading, spacing: 16) {
      HStack {
        Text("筛选条件").font(.headline)
        Spacer()
        Button("重置") { filters = PickFilters() }
      }
      Picker("类型", selection: $filters.type) {
        Text("不限").tag("")
        Text("电影").tag("Movie")
        Text("剧集").tag("Series")
      }.pickerStyle(.segmented).labelsHidden()
      Picker("题材", selection: $filters.genre) {
        Text("全部题材").tag("")
        ForEach(genres, id: \.self) { Text($0).tag($0) }
        if !filters.genre.isEmpty && !genres.contains(filters.genre) { Text(filters.genre).tag(filters.genre) }
      }
      range("时长（分钟）", $filters.minMinutes, $filters.maxMinutes)
      range("作品年份", $filters.minYear, $filters.maxYear)
      HStack {
        Text("最低片库评分")
        TextField("0–10", text: $filters.minRating).textFieldStyle(.roundedBorder)
      }
      Toggle("仅选已确认收录", isOn: $filters.available)
      Text("只信任有效片库快照。设置筛选后，缺少对应信息的作品不会入选。时长和评分以同一条片库记录为准，剧集时长可能为单集时长。")
        .font(.caption).foregroundStyle(Theme.secondary).fixedSize(horizontal: false, vertical: true)
    }.padding(20).background(Theme.surface, in: RoundedRectangle(cornerRadius: 14))
  }

  private func range(_ title: String, _ lower: Binding<String>, _ upper: Binding<String>) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(title)
      HStack {
        TextField("不限", text: lower).accessibilityLabel(title + "下限")
        Text("至").foregroundStyle(Theme.secondary)
        TextField("不限", text: upper).accessibilityLabel(title + "上限")
      }.textFieldStyle(.roundedBorder)
    }
  }

  private func recommendation(_ choice: WatchlistPick.Choice) -> some View {
    HStack(alignment: .top, spacing: 22) {
      Group {
        if let item = choice.resource {
          PosterView(item: item, hero: true)
        } else {
          ZStack {
            Theme.background
            Image(systemName: "film.stack").font(.system(size: 50, weight: .light)).foregroundStyle(Theme.accent)
          }
        }
      }.frame(width: 174, height: 252).clipShape(RoundedRectangle(cornerRadius: 12))
      VStack(alignment: .leading, spacing: 12) {
        Text(choice.title).font(.system(size: 24, weight: .semibold)).lineLimit(3)
        Text(choice.summary).font(.callout).foregroundStyle(Theme.accent)
        if !choice.genres.isEmpty { Text(choice.genres.joined(separator: " · ")).font(.callout).lineLimit(3) }
        if !choice.note.isEmpty { Text(choice.note).font(.callout).lineLimit(4).foregroundStyle(Theme.secondary) }
        if let item = choice.resource {
          Label(item.serverName ?? "片库已有资源", systemImage: "checkmark.circle").font(.callout)
          Button("查看片库详情", systemImage: "arrow.up.right.square") {
            app.navigate(to: .library)
            Task { await app.select(item) }
          }
        } else {
          Text("尚未确认片库收录").font(.caption).foregroundStyle(Theme.secondary)
          if choice.sourceAvailable, let key = choice.origin.key {
            Button("查看来源记录") {
              if choice.origin.kind == "trakt" { app.viewing.select(key: key, title: choice.title) }
              if choice.origin.kind == "douban" { Task { await app.openDouban(id: key) } }
            }
          }
        }
      }.frame(maxWidth: .infinity, alignment: .leading)
    }
  }
}
