import SwiftUI
import EmbyScopeCore

struct MonthlyView: View {
  @Environment(AppModel.self) private var app
  var body: some View {
    @Bindable var model = app.monthly
    VStack(alignment: .leading, spacing: 18) {
      HStack {
        SectionTitle(title: "观影月度回顾", subtitle: "有日期依据的作品与自己的评分")
        Spacer()
        Picker("月份", selection: $model.month) {
          if model.month.isEmpty { Text("本月").tag("") }
          ForEach(model.result?.months ?? (model.month.isEmpty ? [] : [model.month]), id: \.self) { month in Text(month).tag(month) }
        }.frame(width: 180)
        Button("刷新回顾") { model.revision += 1 }
        if model.loading { ProgressView().controlSize(.small) }
      }
      if let error = model.error { Text(error).font(.caption).foregroundStyle(Theme.accent) }
      ScrollView {
        VStack(alignment: .leading, spacing: 24) {
          if let result = model.result {
            Text(result.note).font(.callout).foregroundStyle(Theme.secondary)
            Text("Trakt 日期按 \(result.timeZone) 显示；豆瓣保留原标记日期。").font(.caption).foregroundStyle(Theme.secondary)
            VStack(alignment: .leading, spacing: 12) {
              MonthlyHeader(title: "Trakt 作品", total: result.trakt.total, movies: result.trakt.movies, series: result.trakt.series, page: $model.traktPage, pages: result.trakt.pages, loading: model.loading)
              if result.trakt.items.isEmpty { Text("缓存中没有这个月的 Trakt 作品记录。").font(.callout).foregroundStyle(Theme.secondary) }
              ForEach(result.trakt.items) { entry in
                Button { app.viewing.select(key: entry.work.key, title: entry.work.title) } label: {
                  row(title: entry.work.title, date: entry.date, subtitle: entry.work.type == "Series" ? "剧集 · 有单集已看记录" : "电影", trailing: "观看详情 →")
                }.buttonStyle(.plain)
              }
              ForEach(result.snapshots.filter { $0.kind != "playback" }, id: \.kind) { snapshot in
                Text("\(snapshot.kind == "recent" ? "最近历史" : "全部已看")快照 · \(displayDate(snapshot.updatedAt))").font(.caption2).foregroundStyle(Theme.secondary)
              }
            }
            VStack(alignment: .leading, spacing: 12) {
              MonthlyHeader(title: "豆瓣已看与评分", total: result.douban.total, movies: result.douban.movies, series: result.douban.series, page: $model.doubanPage, pages: result.douban.pages, loading: model.loading)
              if result.douban.items.isEmpty { Text("缓存中没有这个月标记已看的豆瓣作品。").font(.callout).foregroundStyle(Theme.secondary) }
              ForEach(result.douban.items) { item in
                Button { app.doubanSelection = item } label: {
                  row(title: item.title, date: item.date ?? "日期未知", subtitle: "\(item.typeLabel) · 我的评分：\(item.ratingLabel)", trailing: "评分与短评 →")
                }.buttonStyle(.plain)
              }
            }
            if result.ignoredTraktDates + result.ignoredDoubanDates > 0 {
              Text("缺失、异常或未来日期的记录未归入月份。").font(.caption).foregroundStyle(Theme.secondary)
            }
          }
        }.frame(maxWidth: .infinity, alignment: .leading)
      }
    }.padding(28)
      .task(id: [model.month, String(model.traktPage), String(model.doubanPage), String(model.revision)]) {
        if let client = app.client { await model.load(client) }
      }
  }
  private func row(title: String, date: String, subtitle: String, trailing: String) -> some View {
    HStack {
      VStack(alignment: .leading, spacing: 6) {
        Text(title).font(.headline).lineLimit(2)
        Text("\(date) · \(subtitle)").font(.caption).foregroundStyle(Theme.secondary)
      }
      Spacer()
      Text(trailing).font(.caption).foregroundStyle(Theme.accent)
    }.padding(16).frame(maxWidth: .infinity, alignment: .leading).background(Theme.surface, in: RoundedRectangle(cornerRadius: 10))
  }
}

private struct MonthlyHeader: View {
  let title: String
  let total: Int
  let movies: Int
  let series: Int
  @Binding var page: Int
  let pages: Int
  let loading: Bool
  var body: some View {
    HStack {
      VStack(alignment: .leading, spacing: 4) {
        Text("\(title) · \(total) 部").font(.title3.weight(.semibold))
        Text("电影 \(movies) · 剧集 \(series)\(total > movies + series ? " · 未分类 \(total - movies - series)" : "")").font(.caption).foregroundStyle(Theme.secondary)
      }
      Spacer()
      if pages > 1 {
        Button("上一页") { page -= 1 }.disabled(loading || page <= 1).accessibilityLabel("\(title)上一页")
        Text("\(page) / \(pages)").font(.caption)
        Button("下一页") { page += 1 }.disabled(loading || page >= pages).accessibilityLabel("\(title)下一页")
      }
    }
  }
}
