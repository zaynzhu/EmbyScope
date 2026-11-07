import SwiftUI
import EmbyScopeCore

struct TraktDetailView: View {
  @Environment(AppModel.self) private var app
  let selected: TraktSelection
  var body: some View {
    @Bindable var model = app.viewing
    VStack(alignment: .leading, spacing: 18) {
      HStack {
        Text("作品与观看记录").font(.headline)
        Spacer()
        if model.loading { ProgressView().controlSize(.small) }
        Button("关闭") { model.clear() }
      }
      ScrollView {
        VStack(alignment: .leading, spacing: 18) {
          Text(model.detail?.work.title ?? selected.title).font(.system(size: 28, weight: .bold))
          if let result = model.detail {
            if result.work.originalTitle != result.work.title { Text(result.work.originalTitle).foregroundStyle(Theme.secondary) }
            Text([result.work.type == "Movie" ? "电影" : "电视剧", result.work.year.map(String.init), result.work.genres.isEmpty ? nil : result.work.genres.joined(separator: " / ")].compactMap { $0 }.joined(separator: " · "))
              .font(.caption).foregroundStyle(Theme.secondary)
            Text(result.work.overview?.isEmpty == false ? result.work.overview! : "暂无简介，可尝试读取作品资料。")
              .font(.callout).lineSpacing(4).textSelection(.enabled)
            HStack {
              if let time = result.work.metadataAt { Text("资料更新 \(displayDate(time))").font(.caption).foregroundStyle(Theme.secondary) }
              Button("读取作品资料") { Task { if let client = app.client { await model.load(client, refresh: true) } } }
                .disabled(model.loading || app.offline)
            }
            if let error = result.metadataError { Text(error).font(.caption).foregroundStyle(Theme.accent) }
            if let tracking = result.tracking, tracking.supported {
              Button(tracking.following ? "停止追踪这部剧" : "加入追剧") {
                Task {
                  guard let client = app.client else { return }
                  let value = await app.tracking.follow(client, key: selected.id, enabled: !tracking.following)
                  if model.selection?.id == selected.id, let value { model.detail?.tracking = value }
                }
              }.disabled(app.tracking.saving)
            }
            if let error = app.tracking.actionError { Text(error).font(.caption).foregroundStyle(Theme.accent) }
            AddToWatchlistButton(origin: ["kind": "trakt", "key": selected.id]).id(selected.id)
            Divider()
            Text("片库中的资源").font(.headline)
            LibraryMatchesView(result: result.library) { item in
              model.clear()
              app.navigate(to: .library)
              Task { await app.select(item) }
            }
            Divider()
            Text("观看记录").font(.headline)
            Picker("记录来源", selection: $model.collection) {
              Text("最近已看（\(result.counts["recent"] ?? 0)）").tag("recent")
              Text("全部已看（\(result.counts["watched"] ?? 0)）").tag("watched")
              Text("续播（\(result.counts["playback"] ?? 0)）").tag("playback")
            }.pickerStyle(.segmented).onChange(of: model.collection) { _, _ in model.page = 1 }
            Text("Trakt 快照更新 \(displayDate(result.updatedAt)) · 最近记录仅覆盖最近一页，续播不是正在播放。")
              .font(.caption).foregroundStyle(Theme.secondary)
            if result.records.isEmpty { Text("此范围暂无记录").foregroundStyle(Theme.secondary) }
            ForEach(result.records) { item in
              HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 5) {
                  Text(item.type == "episode" ? item.subtitle : item.displayTitle).font(.callout)
                  Text(displayDate(item.pausedAt ?? item.watchedAt)).font(.caption).foregroundStyle(Theme.secondary)
                }
                Spacer()
                if let progress = item.progress { Text("已看 \(progress, specifier: "%.1f")%").font(.caption).foregroundStyle(Theme.accent) }
                if let plays = item.plays { Text("\(plays) 次").font(.caption) }
              }.padding(.vertical, 6)
            }
            HStack {
              Text("\(result.total) 条").font(.caption)
              Spacer()
              Button("上一页") { model.page -= 1 }.disabled(model.loading || model.page <= 1)
              Text("\(result.page) / \(result.pages)").font(.caption)
              Button("下一页") { model.page += 1 }.disabled(model.loading || model.page >= result.pages)
            }
          }
          if let error = model.error {
            HStack { Text(error); Button("重试") { Task { if let client = app.client { await model.load(client) } } } }.font(.caption).foregroundStyle(Theme.accent)
          }
        }.frame(maxWidth: .infinity, alignment: .leading)
      }
    }.padding(28).frame(width: 760, height: 680).background(Theme.background)
      .task(id: [selected.id, model.collection, String(model.page)]) {
        guard let client = app.client else { return }
        await model.load(client)
        if model.detail?.work.metadataAt == nil, model.error == nil, !app.offline { await model.load(client, refresh: true) }
      }
  }
}

struct LibraryMatchesView: View {
  let result: LibraryMatch
  let open: (Media) -> Void
  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text(result.message).font(.caption).foregroundStyle(result.state == "conflict" ? Theme.accent : Theme.secondary)
      ForEach(result.sources) { source in
        HStack(alignment: .top) {
          VStack(alignment: .leading, spacing: 5) {
            Text(source.item.serverName ?? "服务器").font(.subheadline.weight(.semibold))
            Text(source.item.title).font(.callout)
            Text("缓存 \(displayDate(source.cache.updatedAt))\(source.cache.stale ? " · 可能过期" : "")").font(.caption).foregroundStyle(Theme.secondary)
            if let error = source.cache.error ?? source.cache.warning { Text(error).font(.caption).foregroundStyle(Theme.accent) }
          }
          Spacer()
          Button("进入片库详情") { open(source.item) }
        }.padding(12).background(Theme.surface, in: RoundedRectangle(cornerRadius: 8))
      }
    }
  }
}
