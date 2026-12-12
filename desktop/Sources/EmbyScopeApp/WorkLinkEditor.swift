import SwiftUI
import EmbyScopeCore

struct WorkLinkEditor: View {
  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss
  let title: String
  let kind: String
  let key: String
  let type: String
  let link: WorkLink?
  @State private var query = ""
  @State private var page = 1
  @State private var library = true
  @State private var result: UnifiedSearchResult?
  @State private var saving = false
  @State private var error: String?

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      Text("关联「\(title)」").font(.title2.bold()).lineLimit(2)
      Text("请核对年份、类型和编号。只在本机保存关联，移除资源后仍可凭编号识别再次入库的电影。").font(.callout).foregroundStyle(Theme.secondary)
      if let link {
        HStack {
          Text("当前 · \(link.title) · \(link.identity)").font(.callout).lineLimit(2)
          Spacer()
          Button("解除关联", role: .destructive) { save(nil) }
        }
      }
      HStack {
        TextField("输入片名、原名或别名", text: $query).textFieldStyle(.roundedBorder)
        Picker("来源", selection: $library) {
          Text("片库").tag(true)
          Text("Trakt").tag(false)
        }.labelsHidden().pickerStyle(.segmented).frame(width: 180)
      }
      if let error { Text(error).font(.caption).foregroundStyle(Theme.accent) }
      ScrollView {
        VStack(alignment: .leading, spacing: 12) {
          if let result {
            if library {
              ForEach(result.library.items, id: \.key) { item in
                row(item.title, item.serverName ?? "服务器", item.year, item.type ?? "", item.providerIds ?? [:], item.key, item.serverRevision)
              }
            } else {
              ForEach(result.trakt.items) { work in
                row(work.title, "Trakt", work.year, work.type, work.identityConflict ? [:] : work.providerIds, work.key, nil)
              }
            }
            if library ? result.library.total == 0 : result.trakt.total == 0 {
              Text("没有匹配结果，请换个片名或来源。").foregroundStyle(Theme.secondary)
            }
          } else if !query.isEmpty && error == nil { ProgressView().controlSize(.small) }
        }.frame(maxWidth: .infinity, alignment: .leading)
      }
      HStack {
        if let result {
          let pages = library ? result.library.pages : result.trakt.pages
          Button("上一页") { page -= 1 }.disabled(page <= 1)
          Text("\(page) / \(pages)").font(.caption)
          Button("下一页") { page += 1 }.disabled(page >= pages)
        }
        Spacer()
        if saving { ProgressView().controlSize(.small) }
        Button("取消") { dismiss() }.keyboardShortcut(.cancelAction)
      }
    }.padding(26).frame(width: 640, height: 580)
      .disabled(saving).interactiveDismissDisabled(saving)
      .onAppear { query = title }
      .onChange(of: query) { page = 1 }
      .onChange(of: library) { page = 1 }
      .task(id: [query, String(page), String(library)]) {
        result = nil; error = nil
        guard !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, let client = app.client else { return }
        do {
          try await Task.sleep(for: .milliseconds(250))
          let value: UnifiedSearchResult = try await client.get("api/viewing/search", query: ["q": query, library ? "libraryPage" : "traktPage": String(page)])
          guard !Task.isCancelled else { return }
          result = value
        } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
      }
  }

  private func row(_ name: String, _ source: String, _ year: Int?, _ category: String, _ ids: [String: String], _ identity: String, _ revision: Int?) -> some View {
    let mismatch = kind == "manual" && category != type
    let labels = ids.keys.sorted().map { "\($0.uppercased()) \(ids[$0]!)" }.joined(separator: " · ")
    return HStack {
      VStack(alignment: .leading, spacing: 5) {
        Text(name).font(.headline).lineLimit(2)
        Text("\(source) · \(category == "Movie" ? "电影" : "剧集") · \(year.map(String.init) ?? "年份未知")").font(.caption)
        Text(labels.isEmpty ? "没有可靠编号" : labels).font(.caption).foregroundStyle(Theme.secondary)
      }
      Spacer()
      Button(mismatch ? "类型不符" : "确认关联") {
        var fields: [String: Any] = ["kind": library ? "library" : "trakt", "key": identity, "type": category, "providerIds": ids]
        if let revision { fields["revision"] = revision }
        save(fields)
      }.disabled(mismatch || ids.isEmpty)
    }.padding(12).background(Theme.surface, in: RoundedRectangle(cornerRadius: 10))
  }

  private func save(_ fields: [String: Any]?) {
    guard !saving, let client = app.client else { return }
    saving = true
    Task {
      defer { saving = false }
      do {
        let _: OK = try await client.send("api/viewing/links/\(kind)/\(key)", method: fields == nil ? "DELETE" : "PUT", fields: fields ?? [:])
        app.watchlist.revision += 1
        dismiss()
      } catch { self.error = error.localizedDescription }
    }
  }
}
