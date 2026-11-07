import SwiftUI
import EmbyScopeCore

struct SearchView: View {
  @Environment(AppModel.self) private var app
  var body: some View {
    @Bindable var model = app.search
    VStack(alignment: .leading, spacing: 18) {
      SectionTitle(title: "统一搜索", subtitle: "片库资源、Trakt 观看与豆瓣评分 · 一次查找，按来源查看")
      HStack {
        TextField("搜索中文片名、原名或别名", text: $model.query).textFieldStyle(.roundedBorder).frame(maxWidth: 460)
        if model.loading { ProgressView().controlSize(.small) }
        Button("刷新搜索") { model.revision += 1 }
      }
      if let error = model.error { Text(error).font(.caption).foregroundStyle(Theme.accent) }
      ScrollView {
        VStack(alignment: .leading, spacing: 28) {
          if model.query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            EmptyState(title: "找一部作品", message: "搜索本机已同步的资料，不会触发远端全库扫描。")
          } else if let result = model.result {
            VStack(alignment: .leading, spacing: 12) {
              SearchSectionHeader(title: "片库资源", total: result.library.total, page: $model.libraryPage, pages: result.library.pages, loading: model.loading)
              Text("已缓存 \(result.knownServers) / \(result.totalServers) 个服务器\(result.libraryComplete ? "" : " · 部分缓存缺失或过期，结果不代表全部收录")").font(.caption).foregroundStyle(Theme.secondary)
              if result.library.items.isEmpty { Text("片库缓存中没有匹配结果").font(.callout).foregroundStyle(Theme.secondary) }
              ForEach(result.library.items, id: \.key) { item in
                Button { app.navigate(to: .library); Task { await app.select(item) } } label: {
                  resultRow(title: item.title, subtitle: "\(item.serverName ?? "服务器") · \(item.metadata)", trailing: "片库详情 →")
                }.buttonStyle(.plain)
              }
            }
            VStack(alignment: .leading, spacing: 12) {
              SearchSectionHeader(title: "Trakt 观看", total: result.trakt.total, page: $model.traktPage, pages: result.trakt.pages, loading: model.loading)
              if result.trakt.items.isEmpty { Text("Trakt 快照中没有匹配结果；中文名覆盖已补全作品。").font(.callout).foregroundStyle(Theme.secondary) }
              ForEach(result.trakt.items) { work in
                Button { app.viewing.select(key: work.key, title: work.title) } label: {
                  resultRow(title: work.title, subtitle: "\(work.type == "Movie" ? "电影" : "剧集") · \(work.originalTitle)", trailing: "观看记录 →")
                }.buttonStyle(.plain)
              }
            }
            VStack(alignment: .leading, spacing: 12) {
              SearchSectionHeader(title: "豆瓣已看", total: result.douban.total, page: $model.doubanPage, pages: result.douban.pages, loading: model.loading)
              if result.douban.items.isEmpty { Text("豆瓣已看中没有匹配结果").font(.callout).foregroundStyle(Theme.secondary) }
              ForEach(result.douban.items) { item in
                Button { app.doubanSelection = item } label: {
                  resultRow(title: item.title, subtitle: "我的评分：\(item.ratingLabel) · \(item.date ?? "日期未知")", trailing: "评分与短评 →")
                }.buttonStyle(.plain)
              }
            }
          }
        }.frame(maxWidth: .infinity, alignment: .leading)
      }
    }.padding(28)
      .task(id: [model.query, String(model.libraryPage), String(model.traktPage), String(model.doubanPage), String(model.revision)]) {
        do { try await Task.sleep(for: .milliseconds(250)) } catch { return }
        if let client = app.client { await model.load(client) }
      }
  }
  private func resultRow(title: String, subtitle: String, trailing: String) -> some View {
    HStack {
      VStack(alignment: .leading, spacing: 6) {
        Text(title).font(.headline).foregroundStyle(Theme.text).lineLimit(2)
        Text(subtitle).font(.caption).foregroundStyle(Theme.secondary).lineLimit(2)
      }
      Spacer()
      Text(trailing).font(.caption).foregroundStyle(Theme.accent)
    }.padding(16).frame(maxWidth: .infinity, alignment: .leading).background(Theme.surface, in: RoundedRectangle(cornerRadius: 10))
  }
}

private struct SearchSectionHeader: View {
  let title: String
  let total: Int
  @Binding var page: Int
  let pages: Int
  let loading: Bool
  var body: some View {
    HStack {
      Text("\(title) · \(total)").font(.title3.weight(.semibold))
      Spacer()
      if pages > 1 {
        Button("上一页") { page -= 1 }.disabled(loading || page <= 1).accessibilityLabel("\(title)上一页")
        Text("\(page) / \(pages)").font(.caption)
        Button("下一页") { page += 1 }.disabled(loading || page >= pages).accessibilityLabel("\(title)下一页")
      }
    }
  }
}
