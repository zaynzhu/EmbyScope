import SwiftUI
import EmbyScopeCore

struct LibraryChangesView: View {
  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss
  @State var server: String
  @State private var kind = ""
  @State private var filterDate = false
  @State private var date = Date()
  @State private var page = 1
  @State private var result: LibraryChanges?
  @State private var error: String?
  @State private var revision = 0

  private var filters: [String: String] {
    var query = ["server": server, "kind": kind]
    if filterDate { query.merge(LibraryChanges.dayRange(date)) { _, new in new } }
    return query
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      HStack {
        SectionTitle(title: "片库变化", subtitle: "按各服务器的电影和整剧条目比较 · 时间为本机发现时间")
        Spacer()
        Button("完成") { dismiss() }.keyboardShortcut(.cancelAction)
      }
      HStack(spacing: 12) {
        Picker("服务器", selection: $server) {
          Text("全部服务器").tag("all")
          ForEach(app.servers) { Text($0.name).tag($0.id) }
        }.labelsHidden().frame(width: 170)
        Picker("变化", selection: $kind) {
          Text("全部").tag("")
          Text("新增").tag("added")
          Text("移除").tag("removed")
          Text("改名").tag("renamed")
        }.labelsHidden().pickerStyle(.segmented).frame(width: 244)
        Spacer()
        Toggle("指定日期", isOn: $filterDate)
        DatePicker("日期", selection: $date, displayedComponents: .date).labelsHidden().disabled(!filterDate)
      }
      Text("首次完整校准建立基线，后续只比较成功的完整校准。移除表示本次未读到该条目，可能与权限调整有关。").font(.caption).foregroundStyle(Theme.secondary)
      if let error { Text(error).foregroundStyle(Theme.accent) }
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 10) {
          if result?.items.isEmpty == true {
            EmptyState(title: "没有符合条件的变化", message: "可调整筛选范围，或在下次完整校准后回来查看。")
          }
          ForEach(result?.items ?? []) { change in
            HStack(spacing: 16) {
              Text(change.label).font(.callout.bold()).foregroundStyle(change.kind == "removed" ? Theme.secondary : Theme.accent)
              VStack(alignment: .leading, spacing: 6) {
                Text((change.previousTitle.map { "\($0) → " } ?? "") + change.title).font(.headline).textSelection(.enabled)
                Text("\(change.serverName) · \(change.type == "Movie" ? "电影" : "剧集")\(change.year.map { " · \($0)" } ?? "")").font(.caption).foregroundStyle(Theme.secondary)
              }
              Spacer()
              Text(change.observedLabel).font(.caption.monospacedDigit()).foregroundStyle(Theme.secondary)
            }.padding(14).background(Theme.surface, in: RoundedRectangle(cornerRadius: 10))
          }
        }
      }
      HStack {
        if let result { Text("匹配 \(result.total) 条 · 本机保留最近 \(result.retained) 条").font(.caption) }
        else if error == nil { ProgressView().controlSize(.small) }
        Button("刷新") { revision += 1 }
        Spacer()
        Button("上一页") { page -= 1 }.disabled(page <= 1 || result == nil)
        Text("\(page) / \(result?.pages ?? page)").font(.caption)
        Button("下一页") { page += 1 }.disabled(page >= (result?.pages ?? page))
      }
    }.padding(26).frame(width: 816, height: 590)
      .onChange(of: filters) { page = 1 }
      .task(id: filters.merging(["page": String(page), "revision": String(revision)]) { _, new in new }) {
        guard let client = app.client else { return }
        result = nil; error = nil
        do {
          var query = filters
          query["page"] = String(page)
          let value: LibraryChanges = try await client.get("api/library/changes", query: query)
          guard !Task.isCancelled else { return }
          result = value; error = value.error; page = value.page
        } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
      }
  }
}
