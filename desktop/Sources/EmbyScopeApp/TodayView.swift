import SwiftUI
import EmbyScopeCore

struct TodayView: View {
  @Environment(AppModel.self) private var app
  var body: some View {
    VStack(alignment: .leading, spacing: 22) {
      HStack {
        SectionTitle(title: "今天看什么", subtitle: "从已收录的关注作品中挑一部 · 全部服务器")
        Spacer()
        if app.today.loading { ProgressView().controlSize(.small) }
        Button("入库提示 · \(app.arrivals.result?.unread ?? 0) 未读") { app.navigate(to: .arrivals) }
        Button("月度回顾") { app.navigate(to: .monthly) }
        Button("刷新推荐") { app.today.revision += 1 }
      }
      if let error = app.today.error { Text("读取失败，保留上次结果：\(error)").font(.caption).foregroundStyle(Theme.accent) }
      if let today = app.today.result {
        HStack(alignment: .top, spacing: 20) {
          VStack(alignment: .leading, spacing: 12) {
            sectionHeader("追剧下一集已收录", total: today.nextTotal, page: .tracking)
            if today.next.isEmpty { Text("暂未确认有可接着看的下一集。到追剧页核对单集快照。").font(.callout).foregroundStyle(Theme.secondary) }
            ForEach(today.next) { entry in
              Button { app.viewing.select(key: entry.work.key, title: entry.work.title) } label: {
                recommendation(title: entry.work.title, subtitle: entry.target?.label ?? "下一集", detail: entry.sources.filter { $0.state == "available" }.map { $0.item.serverName ?? "服务器" }.joined(separator: " · "))
              }.buttonStyle(.plain)
            }
          }.frame(maxWidth: .infinity, alignment: .topLeading)
          VStack(alignment: .leading, spacing: 12) {
            sectionHeader("待看已有资源", total: today.watchlistTotal, page: .watchlist)
            if today.watchlist.isEmpty { Text("暂无可靠匹配。先加入待看作品；缺编号或缓存过期时保留待确认。").font(.callout).foregroundStyle(Theme.secondary) }
            ForEach(today.watchlist) { entry in
              VStack(alignment: .leading, spacing: 8) {
                Text(entry.work.title).font(.headline).lineLimit(2)
                if !entry.note.isEmpty { Text(entry.note).font(.caption).foregroundStyle(Theme.secondary).lineLimit(2) }
                ForEach(entry.library.sources) { source in
                  Button("\(source.item.serverName ?? "服务器") · 查看资源 →") {
                    app.navigate(to: .library)
                    Task { await app.select(source.item) }
                  }.font(.caption)
                }
              }.padding(16).frame(maxWidth: .infinity, alignment: .leading).background(Theme.surface, in: RoundedRectangle(cornerRadius: 10))
            }
          }.frame(maxWidth: .infinity, alignment: .topLeading)
        }
        Text("只展示有效缓存中的收录线索，未验证视频能否播放；每组最多展示 6 部，全部作品可进入对应页面查看。").font(.caption2).foregroundStyle(Theme.secondary)
      }
    }
  }
  private func sectionHeader(_ title: String, total: Int, page: Page) -> some View {
    HStack {
      Text("\(title) · \(total)").font(.headline)
      Spacer()
      Button("查看全部") { app.navigate(to: page) }.font(.caption)
    }
  }
  private func recommendation(title: String, subtitle: String, detail: String) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(title).font(.headline).lineLimit(2)
      Text(subtitle).font(.callout)
      Text(detail).font(.caption).foregroundStyle(Theme.secondary).lineLimit(2)
    }.padding(16).frame(maxWidth: .infinity, alignment: .leading).background(Theme.surface, in: RoundedRectangle(cornerRadius: 10))
  }
}
