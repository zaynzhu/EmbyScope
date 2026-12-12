import SwiftUI
import EmbyScopeCore

struct ArrivalView: View {
  @Environment(AppModel.self) private var app
  var body: some View {
    @Bindable var model = app.arrivals
    VStack(alignment: .leading, spacing: 18) {
      HStack {
        SectionTitle(title: "入库提示", subtitle: "你追的下一集、想看的电影 · 基于成功更新的本地快照")
        Spacer()
        if model.loading { ProgressView().controlSize(.small) }
        Button("刷新提示") { Task { if let client = app.client { await model.load(client) } } }
      }
      Text("首次读取只建立基线；证据过期或读取失败时不判定新增。这里记录发现收录的时间，不是服务器实际入库时间，也不保证视频可播放。").font(.caption).foregroundStyle(Theme.secondary)
      if let error = model.error { Text(error).font(.caption).foregroundStyle(Theme.accent) }
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 14) {
          if model.result?.items.isEmpty == true { EmptyState(title: "暂无入库提示", message: "先加入追剧或待看电影。之后按已有方式同步片库、读取单剧，确认由未收录变为已收录时会在这里提示。") }
          ForEach(model.result?.items ?? []) { entry in
            VStack(alignment: .leading, spacing: 10) {
              HStack {
                if entry.readAt == nil { Circle().fill(Theme.accent).frame(width: 7, height: 7).accessibilityLabel("未读") }
                Text(entry.work.title).font(.headline)
                Spacer()
                Text(displayDate(entry.createdAt)).font(.caption).foregroundStyle(Theme.secondary)
              }
              Text(entry.label).font(.callout)
              Text(entry.sources.joined(separator: " · ")).font(.caption).foregroundStyle(Theme.secondary)
              HStack {
                Button(entry.destination.kind == "tracking" ? "剧集详情" : "电影详情", systemImage: "arrow.up.right.square") {
                  Task {
                    guard let client = app.client, let target = await model.target(client, id: entry.id),
                          app.authenticated, app.page == .arrivals else { return }
                    if let item = target.item { await app.select(item) }
                    else if let key = target.key { app.viewing.select(key: key, title: entry.work.title) }
                  }
                }.disabled(model.loading || model.saving)
                Button(entry.destination.kind == "tracking" ? "查看追剧" : "查看待看片单") { app.navigate(to: entry.destination.kind == "tracking" ? .tracking : .watchlist) }
                Spacer()
                if entry.readAt == nil { Button("标为已读") { Task { if let client = app.client { await model.markRead(client, id: entry.id) } } }.disabled(model.saving) }
                else { Text("已读").font(.caption).foregroundStyle(Theme.secondary) }
              }
            }.padding(18).background(Theme.surface, in: RoundedRectangle(cornerRadius: 12))
          }
        }
      }
      HStack {
        Text("\(model.result?.unread ?? 0) 条未读 · 共 \(model.result?.total ?? 0) 条").font(.caption)
        Spacer()
        Button("上一页") { model.page -= 1 }.disabled(model.loading || model.page <= 1)
        Text("\(model.result?.page ?? 1) / \(model.result?.pages ?? 1)").font(.caption)
        Button("下一页") { model.page += 1 }.disabled(model.loading || model.page >= (model.result?.pages ?? 1))
      }
    }.padding(28)
      .task(id: model.page) { if let client = app.client { await model.load(client) } }
  }
}
