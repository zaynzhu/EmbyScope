import SwiftUI
import EmbyScopeCore

struct AddToWatchlistButton: View {
  @Environment(AppModel.self) private var app
  let origin: [String: String]
  @State private var added = false
  @State private var failure: String?
  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Button(added ? "已加入待看" : "加入待看片单", systemImage: added ? "checkmark" : "bookmark") {
        Task {
          guard let client = app.client else { return }
          let success = await app.watchlist.save(client, fields: ["origin": origin])
          added = success; failure = success ? nil : app.watchlist.error
        }
      }.disabled(app.watchlist.saving || added)
      if let failure { Text(failure).font(.caption).foregroundStyle(Theme.accent) }
    }
  }
}

struct WatchlistView: View {
  @Environment(AppModel.self) private var app
  @State private var adding = false
  @State private var editing: WatchlistEntry?
  @State private var linking: WatchlistEntry?
  @State private var title = ""
  @State private var type = "Movie"
  var body: some View {
    @Bindable var model = app.watchlist
    VStack(alignment: .leading, spacing: 18) {
      HStack {
        SectionTitle(title: "待看片单", subtitle: "想看的作品、留给自己的备注 · 只保存在本机")
        Spacer()
        Button("智能选片", systemImage: "shuffle") { app.navigate(to: .picker) }
        Button("记一部想看的", systemImage: "plus") { adding = true }.buttonStyle(GoldButton())
      }
      TextField("搜索片名或备注", text: $model.query).textFieldStyle(.roundedBorder).frame(maxWidth: 360)
      if let error = model.error { Text(error).font(.caption).foregroundStyle(Theme.accent) }
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 18) {
          if model.result?.items.isEmpty == true { EmptyState(title: "没有匹配的待看作品", message: "可以手动记片名，也可以从片库、Trakt 或豆瓣详情加入。") }
          ForEach(model.result?.items ?? []) { entry in
            VStack(alignment: .leading, spacing: 12) {
              HStack {
                if entry.pinned { Image(systemName: "pin.fill").foregroundStyle(Theme.accent) }
                Text(entry.work.title).font(.title3.weight(.semibold))
                Spacer()
                Button(entry.pinned ? "取消置顶" : "置顶") { Task { if let client = app.client { _ = await model.save(client, id: entry.id, method: "PUT", fields: ["note": entry.note, "pinned": !entry.pinned]) } } }.disabled(model.saving)
                Button("备注与管理") { editing = entry }
              }
              Text("\(entry.work.type == "Series" ? "剧集" : entry.work.type == "Movie" ? "电影" : "未分类") · \(entry.sourceLabel) · 加入于 \(displayDate(entry.createdAt))").font(.caption).foregroundStyle(Theme.secondary)
              if !entry.note.isEmpty { Text(entry.note).font(.callout).textSelection(.enabled) }
              if ["manual", "douban"].contains(entry.work.origin.kind) {
                HStack {
                  Button(entry.work.link == nil ? "关联作品" : "管理关联", systemImage: "link") { linking = entry }
                  if let link = entry.work.link {
                    Text("\(link.title) · \(link.identity)").font(.caption).foregroundStyle(Theme.secondary).lineLimit(2)
                  }
                }
              }
              if entry.sourceAvailable {
                Button("打开来源记录") { openSource(entry) }
              } else if entry.work.origin.kind != "manual" { Text("来源记录已失效，片单与备注仍保留。").font(.caption).foregroundStyle(Theme.secondary) }
              LibraryMatchesView(result: entry.library) { item in app.navigate(to: .library); Task { await app.select(item) } }
            }.padding(20).background(Theme.surface, in: RoundedRectangle(cornerRadius: 12))
          }
        }
      }
      HStack {
        Text("\(model.result?.total ?? 0) 部待看").font(.caption)
        if model.loading { ProgressView().controlSize(.small) }
        Button("刷新") { model.revision += 1 }
        Spacer()
        Button("上一页") { model.page -= 1 }.disabled(model.loading || model.page <= 1)
        Text("\(model.result?.page ?? 1) / \(model.result?.pages ?? 1)").font(.caption)
        Button("下一页") { model.page += 1 }.disabled(model.loading || model.page >= (model.result?.pages ?? 1))
      }
    }.padding(28)
      .task(id: [model.query, String(model.page), String(model.revision)]) {
        do { try await Task.sleep(for: .milliseconds(250)) } catch { return }
        if let client = app.client { await model.load(client) }
      }
      .sheet(isPresented: $adding) {
        VStack(alignment: .leading, spacing: 20) {
          Text("记一部想看的").font(.title2)
          TextField("片名", text: $title).textFieldStyle(.roundedBorder)
          Picker("类型", selection: $type) { Text("电影").tag("Movie"); Text("剧集").tag("Series") }.pickerStyle(.segmented)
          Text("加入后可关联片库或 Trakt 里的同一作品，确认编号后才能判断收录。").font(.caption).foregroundStyle(Theme.secondary)
          if let error = model.error { Text(error).font(.caption).foregroundStyle(Theme.accent) }
          HStack {
            Button("取消") { adding = false }
            Spacer()
            Button("加入待看") { Task {
              if let client = app.client, await model.save(client, fields: ["origin": ["kind": "manual"], "title": title, "type": type]) { adding = false; title = "" }
            } }.disabled(model.saving || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || title.count > 500)
          }
        }.padding(28).frame(width: 440)
      }
      .sheet(item: $editing) { entry in WatchlistEditor(entry: entry) }
      .sheet(item: $linking) { entry in
        WorkLinkEditor(title: entry.work.title, kind: entry.work.origin.kind, key: entry.work.origin.key ?? entry.id,
                       type: entry.work.type, link: entry.work.link)
      }
  }
  private func openSource(_ entry: WatchlistEntry) {
    let origin = entry.work.origin
    if origin.kind == "trakt", let key = origin.key { app.viewing.select(key: key, title: entry.work.title) }
    else if origin.kind == "library", let serverId = origin.serverId, let itemId = origin.itemId {
      app.navigate(to: .library)
      Task { await app.selectReference(serverId: serverId, itemId: itemId) }
    } else if origin.kind == "douban", let key = origin.key { Task { await app.openDouban(id: key) } }
  }
}

private struct WatchlistEditor: View {
  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss
  let entry: WatchlistEntry
  @State private var note: String
  @State private var pinned: Bool
  init(entry: WatchlistEntry) {
    self.entry = entry
    _note = State(initialValue: entry.note); _pinned = State(initialValue: entry.pinned)
  }
  var body: some View {
    VStack(alignment: .leading, spacing: 18) {
      Text(entry.work.title).font(.title2)
      Toggle("置顶", isOn: $pinned)
      Text("留给自己的备注").font(.headline)
      TextEditor(text: $note).frame(height: 160).border(Theme.line)
      Text("\(note.count) / 4000 字").font(.caption).foregroundStyle(Theme.secondary)
      if let error = app.watchlist.error { Text(error).font(.caption).foregroundStyle(Theme.accent) }
      HStack {
        Button("移出待看", role: .destructive) { Task { if let client = app.client, await app.watchlist.save(client, id: entry.id, method: "DELETE", fields: [:]) { dismiss() } } }
        Spacer()
        Button("取消") { dismiss() }
        Button("保存") { Task { if let client = app.client, await app.watchlist.save(client, id: entry.id, method: "PUT", fields: ["note": note, "pinned": pinned]) { dismiss() } } }.disabled(note.count > 4000)
      }.disabled(app.watchlist.saving)
    }.padding(28).frame(width: 500)
  }
}
