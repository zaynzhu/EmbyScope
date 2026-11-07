import SwiftUI
import EmbyScopeCore

struct TrackingView: View {
  @Environment(AppModel.self) private var app
  var body: some View {
    @Bindable var model = app.tracking
    VStack(alignment: .leading, spacing: 18) {
      HStack {
        SectionTitle(title: "追剧", subtitle: "续播中的剧集与主动追踪的作品 · 不推定前面的集数全部看过")
        Spacer()
        Button("从观看记录添加") { app.navigate(to: .trakt) }
      }
      TextField("搜索正在追的剧", text: $model.query).textFieldStyle(.roundedBorder).frame(maxWidth: 360)
      if let error = model.actionError ?? model.error { Text(error).font(.caption).foregroundStyle(Theme.accent) }
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 18) {
          if let result = model.result, result.items.isEmpty {
            EmptyState(title: result.connected ? "还没有追踪的剧集" : "尚未连接 Trakt", message: "在 Trakt 作品详情中加入追剧；已有续播记录的剧集会自动出现在这里。")
          }
          ForEach(model.result?.items ?? []) { entry in
            VStack(alignment: .leading, spacing: 12) {
              HStack {
                Button(entry.work.title) { app.viewing.select(key: entry.id, title: entry.work.title) }.buttonStyle(.plain).font(.title3.weight(.semibold)).disabled(entry.work.unavailable == true)
                Spacer()
                Text(entry.stateLabel).font(.caption).foregroundStyle(Theme.accent)
                Button("停止追踪") { Task { if let client = app.client { _ = await model.follow(client, key: entry.id, enabled: false) } } }.disabled(model.saving)
              }
              if entry.work.unavailable == true { Text("当前 Trakt 快照已没有这部剧，保留你的追踪选择。").font(.caption).foregroundStyle(Theme.accent) }
              if let watched = entry.watched {
                Text("最近记录已看：\(watched.subtitle) · \(displayDate(watched.watchedAt))").font(.caption).foregroundStyle(Theme.secondary)
              }
              if let target = entry.target {
                Text(target.label).font(.headline)
                if target.mode == "resume", let progress = entry.playback?.progress {
                  ProgressView(value: progress, total: 100).tint(Theme.gold)
                  Text("进度快照 \(progress, specifier: "%.1f")%").font(.caption)
                }
              }
              Text(entry.message).font(.caption).foregroundStyle(Theme.secondary)
              ForEach(entry.sources) { source in
                HStack(alignment: .top) {
                  VStack(alignment: .leading, spacing: 4) {
                    Text("\(source.item.serverName ?? "服务器") · \(source.state == "available" ? "包含该集" : source.state == "notFound" ? "缓存中没有该集" : "待确认")").font(.callout)
                    Text(source.reasons.isEmpty ? "单集快照 \(displayDate(source.updatedAt))" : source.reasons.joined(separator: "；")).font(.caption).foregroundStyle(Theme.secondary)
                  }
                  Spacer()
                  Button("片库详情") { app.navigate(to: .library); Task { await app.select(source.item) } }
                  Button(source.running ? "读取中…" : "读取本剧单集") { Task { if let client = app.client { await model.readEpisodes(client, item: source.item) } } }
                    .disabled(source.running || model.saving || app.offline)
                }
              }
              Text("观看快照 \(displayDate(entry.updatedAt))").font(.caption2).foregroundStyle(Theme.secondary)
            }.padding(20).frame(maxWidth: .infinity, alignment: .leading).background(Theme.surface, in: RoundedRectangle(cornerRadius: 12))
          }
        }
      }
      HStack {
        Text("\(model.result?.total ?? 0) 部剧集").font(.caption)
        if model.loading { ProgressView().controlSize(.small) }
        Button("刷新本地状态") { model.revision += 1 }
        Spacer()
        Button("上一页") { model.page -= 1 }.disabled(model.loading || model.page <= 1)
        Text("\(model.result?.page ?? 1) / \(model.result?.pages ?? 1)").font(.caption)
        Button("下一页") { model.page += 1 }.disabled(model.loading || model.page >= (model.result?.pages ?? 1))
      }
    }.padding(28)
      .task(id: [model.query, String(model.page), String(model.revision)]) {
        guard let client = app.client else { return }
        do { try await Task.sleep(for: .milliseconds(250)) } catch { return }
        repeat {
          await model.load(client)
          guard model.result?.running == true, model.error == nil else { return }
          do { try await Task.sleep(for: .seconds(2)) } catch { return }
        } while !Task.isCancelled
      }
  }
}
