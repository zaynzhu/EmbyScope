import SwiftUI
import EmbyScopeCore

struct CacheManagementView: View {
  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss
  @State private var summary: CacheSummary?
  @State private var selection: CacheSummary.Category?
  @State private var loading = false
  @State private var error: String?
  @State private var message: String?

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      HStack {
        SectionTitle(title: "本机缓存", subtitle: "所有服务器和观影来源 · 分类大小只统计数据内容")
        Spacer()
        if loading { ProgressView().controlSize(.small) }
        Button("刷新") { Task { await load() } }.disabled(loading)
        Button("完成") { dismiss() }.disabled(loading).keyboardShortcut(.cancelAction)
      }
      if let summary {
        Text("数据库 \(CacheSummary.size(summary.databaseBytes))，其中空闲页 \(CacheSummary.size(summary.reusableBytes))。清理后空间由数据库复用，文件大小可能不变。")
          .font(.caption).foregroundStyle(Theme.secondary)
        ScrollView {
          VStack(spacing: 10) {
            ForEach(summary.categories) { category in
              HStack {
                Text(category.name).font(.headline).frame(width: 164, alignment: .leading)
                Text("\(category.count) 条").monospacedDigit().frame(width: 78, alignment: .trailing)
                Text(CacheSummary.size(category.bytes)).monospacedDigit().frame(width: 98, alignment: .trailing)
                Spacer()
                Text(category.label).font(.caption).foregroundStyle(Theme.secondary)
                Button("清理…") { selection = category }
                  .disabled(loading || app.offline || app.demo || category.busy || category.removable == 0)
                  .accessibilityLabel("清理\(category.name)")
              }.padding(12).background(Theme.surface, in: RoundedRectangle(cornerRadius: 10))
            }
          }
        }
      }
      if let error { Text(error).font(.callout).foregroundStyle(Theme.accent) }
      if let message { Text(message).font(.callout) }
      if app.offline || app.demo { Text("离线预览或演示模式下只能查看占用。").font(.caption).foregroundStyle(Theme.accent) }
      Text("保留没有可用下载地址的豆瓣图片、镜像映射、观影记录、片单和连接配置。清理后再次查看可能需要联网。")
        .font(.caption).foregroundStyle(Theme.secondary)
    }.padding(24).frame(width: 688, height: 596).background(Theme.background)
      .interactiveDismissDisabled(loading)
      .task { await load() }
      .alert("清理\(selection?.name ?? "缓存")？", isPresented: Binding(get: { selection != nil }, set: { if !$0 { selection = nil } }), presenting: selection) { category in
        Button("取消", role: .cancel) {}
        Button("清理本机缓存", role: .destructive) { Task { await load(clearing: category) } }
      } message: { category in
        Text("将清理所有来源下该类的可清理数据（当前 \(category.removable) 条）。远端文件不会改变，重新读取需要对应服务仍可访问。")
      }
  }

  private func load(clearing category: CacheSummary.Category? = nil) async {
    guard let client = app.client, !loading else { return }
    loading = true; error = nil; message = nil
    defer { loading = false }
    do {
      if let category {
        let value: CacheSummary = try await client.send("api/cache/\(category.id)", method: "DELETE", fields: [:])
        guard !Task.isCancelled, app.authenticated else { return }
        summary = value
        message = "\(category.name)已清理。"
        if category.id == "resources" {
          app.closeDetail(); app.inventory.clear(); app.library = nil
        } else { PosterCache.shared.clear() }
        if category.id == "douban" { await app.douban.loadStatus(client) }
      } else {
        let value: CacheSummary = try await client.get("api/cache")
        if !Task.isCancelled { summary = value }
      }
    } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
  }
}
