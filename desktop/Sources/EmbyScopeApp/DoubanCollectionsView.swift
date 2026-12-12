import SwiftUI
import EmbyScopeCore

struct DoubanCollectionsView: View {
  @Environment(AppModel.self) private var app
  @State private var collections: [DoubanCollection]?
  @State private var selectedID: String?
  @State private var draft: DoubanCollectionDraft?
  @State private var sharing: DoubanCollection?
  @State private var loading = false
  @State private var deleting = false
  @State private var confirmDelete = false
  @State private var error: String?

  private var selection: DoubanCollection? { collections?.first { $0.id == selectedID } }

  var body: some View {
    VStack(alignment: .leading, spacing: 20) {
      HStack {
        SectionTitle(title: "我的片单", subtitle: "从豆瓣已看中挑选作品，按你的喜好排列")
        Spacer()
        Button { app.douban.invalidateCollections() } label: { Image(systemName: "arrow.clockwise") }
          .help("刷新片单").accessibilityLabel("刷新片单").disabled(loading || deleting)
        Button("新建片单") { draft = DoubanCollectionDraft() }
          .buttonStyle(.borderedProminent).disabled(collections == nil || loading || deleting)
      }
      if let error { Text(error).font(.callout).foregroundStyle(Theme.accent) }
      if let collections, !collections.isEmpty {
        HStack(alignment: .top, spacing: 22) {
          sidebar(collections)
          if let selection { contents(selection) }
        }
      } else if loading || (collections == nil && error == nil) {
        ProgressView("正在读取片单…").frame(maxWidth: .infinity, maxHeight: .infinity)
      } else if collections?.isEmpty == true {
        EmptyState(title: "还没有片单", message: "新建一份「一生最爱的 10 部电影」或「2026 十大剧集」，把想留住的作品排进去。")
          .frame(maxHeight: .infinity)
      } else {
        Spacer()
      }
    }
    .padding(28)
    .task(id: app.douban.collectionRevision) { await load() }
    .sheet(item: $sharing) { collection in ArtworkPreview(artwork: .collection(collection)) }
    .sheet(item: $draft) { draft in
      DoubanCollectionEditor(draft: draft) { saved in
        if let index = collections?.firstIndex(where: { $0.id == saved.id }) { collections?[index] = saved }
        else { collections?.insert(saved, at: 0) }
        selectedID = saved.id
        app.douban.invalidateCollections()
      }
    }
    .alert("删除片单？", isPresented: $confirmDelete, presenting: selection) { collection in
      Button("删除", role: .destructive) { Task { await remove(collection) } }
      Button("取消", role: .cancel) {}
    } message: { collection in
      Text("将删除「\(collection.title)」及其中的排序。豆瓣已看记录仍可在原页面查看。")
    }
  }

  private func sidebar(_ collections: [DoubanCollection]) -> some View {
    ScrollView {
      VStack(spacing: 4) {
        ForEach(collections) { collection in
          Button {
            selectedID = collection.id
          } label: {
            HStack(spacing: 10) {
              Text(collection.title).font(.callout.weight(.medium)).lineLimit(2)
              Spacer(minLength: 0)
              Text("\(collection.items.count) 部").font(.caption.monospacedDigit()).foregroundStyle(Theme.secondary)
            }
            .padding(12).frame(maxWidth: .infinity, alignment: .leading)
            .background(selectedID == collection.id ? Theme.gold.opacity(0.26) : .clear, in: RoundedRectangle(cornerRadius: 8))
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain).accessibilityAddTraits(selectedID == collection.id ? .isSelected : [])
        }
      }.padding(8)
    }
    .frame(width: 218, alignment: .leading)
    .background(Theme.surface, in: RoundedRectangle(cornerRadius: 12))
  }

  private func contents(_ collection: DoubanCollection) -> some View {
    VStack(alignment: .leading, spacing: 16) {
      HStack {
        Text(collection.title).font(.title2.weight(.semibold)).lineLimit(2)
        Spacer()
        Button("分享海报", systemImage: "square.and.arrow.up") { sharing = collection }
          .disabled(collection.items.isEmpty).help("按当前顺序分享前 10 部作品")
        Button("编辑片单") { draft = DoubanCollectionDraft(collection) }
        Button { confirmDelete = true } label: { Image(systemName: "trash") }
          .help("删除片单").accessibilityLabel("删除片单")
      }.disabled(loading || deleting)
      if collection.items.isEmpty {
        EmptyState(title: "这份片单还是空的", message: "打开编辑片单，从豆瓣已看里挑选作品。")
          .frame(maxHeight: .infinity)
      } else {
        ScrollView {
          LazyVGrid(columns: [GridItem(.adaptive(minimum: 132, maximum: 180), spacing: 18)], alignment: .leading, spacing: 20) {
            ForEach(Array(collection.items.enumerated()), id: \.element.id) { index, item in
              Button { app.doubanSelection = item } label: {
                VStack(alignment: .leading, spacing: 8) {
                  DoubanPoster(item: item).aspectRatio(2.0 / 3, contentMode: .fit)
                    .clipShape(RoundedRectangle(cornerRadius: 8))
                    .overlay(alignment: .topLeading) {
                      Text("\(index + 1)").font(.caption.monospacedDigit().weight(.semibold))
                        .padding(8).background(Theme.surface, in: RoundedRectangle(cornerRadius: 6)).padding(8)
                    }
                  Text(item.title).font(.headline).lineLimit(2)
                  Text("\(item.typeLabel) · \(item.ratingLabel)").font(.caption).foregroundStyle(Theme.secondary)
                }.frame(maxWidth: .infinity, alignment: .leading)
              }.buttonStyle(.plain)
            }
          }.padding(.bottom, 8)
        }.id(collection.id)
      }
    }.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }

  private func load() async {
    guard let client = app.client else { return }
    loading = true
    defer { if !Task.isCancelled { loading = false } }
    do {
      let value: [DoubanCollection] = try await client.get("api/douban/collections")
      guard !Task.isCancelled else { return }
      collections = value
      if selection == nil { selectedID = value.first?.id }
      error = nil
    } catch {
      if !Task.isCancelled { self.error = error.localizedDescription }
    }
  }

  private func remove(_ collection: DoubanCollection) async {
    guard let client = app.client, !deleting else { return }
    deleting = true
    defer { deleting = false }
    do {
      let _: OK = try await client.send("api/douban/collections/\(collection.id)", method: "DELETE", fields: ["revision": collection.revision])
      collections?.removeAll { $0.id == collection.id }
      if selection == nil { selectedID = collections?.first?.id }
      error = nil
      app.douban.invalidateCollections()
    } catch { self.error = error.localizedDescription }
  }
}

private struct DoubanCollectionDraft: Identifiable {
  let id: String
  let title: String
  let items: [DoubanItem]
  let revision: Int

  init(_ collection: DoubanCollection? = nil) {
    id = collection?.id ?? UUID().uuidString.lowercased()
    title = collection?.title ?? ""
    items = collection?.items ?? []
    revision = collection?.revision ?? 0
  }
}

private struct DoubanCollectionEditor: View {
  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss
  let draft: DoubanCollectionDraft
  let onSave: (DoubanCollection) -> Void
  @State private var title: String
  @State private var items: [DoubanItem]
  @State private var source = DoubanModel()
  @State private var saving = false
  @State private var error: String?

  init(draft: DoubanCollectionDraft, onSave: @escaping (DoubanCollection) -> Void) {
    self.draft = draft
    self.onSave = onSave
    _title = State(initialValue: draft.title)
    _items = State(initialValue: draft.items)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      Text(draft.revision == 0 ? "新建片单" : "编辑片单").font(.title2.weight(.semibold))
      TextField("片单名称", text: $title, prompt: Text("例如 2026 十大剧集"))
        .textFieldStyle(.roundedBorder).accessibilityLabel("片单名称").disabled(saving)
      HStack(alignment: .top, spacing: 18) {
        ranking.frame(width: 300)
        Divider()
        candidates.frame(maxWidth: .infinity, alignment: .topLeading)
      }.disabled(saving)
      HStack {
        if let error { Text(error).font(.callout).foregroundStyle(Theme.accent) }
        Spacer()
        Button("取消") { dismiss() }.keyboardShortcut(.cancelAction).disabled(saving)
        Button(saving ? "正在保存…" : "保存片单") { Task { await save() } }
          .buttonStyle(.borderedProminent)
          .disabled(saving || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
      }
    }
    .padding(24).frame(width: 900, height: 526).background(Theme.background)
    .interactiveDismissDisabled(saving)
    .task(id: source.filters) {
      guard let client = app.client else { return }
      do { try await Task.sleep(for: .milliseconds(250)) } catch { return }
      await source.refreshList(client)
    }
  }

  private var ranking: some View {
    VStack(alignment: .leading, spacing: 10) {
      Text("已选作品 · \(items.count) 部").font(.headline)
      ScrollView {
        if items.isEmpty {
          Text("从右侧选择作品").font(.callout).foregroundStyle(Theme.secondary)
            .frame(maxWidth: .infinity, minHeight: 110)
        } else {
          LazyVStack(spacing: 0) {
            ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
              HStack(spacing: 8) {
                Text("\(index + 1)").font(.caption.monospacedDigit()).frame(minWidth: 20, alignment: .leading)
                Text(item.title).lineLimit(2)
                Spacer(minLength: 0)
                Button { items.swapAt(index, index - 1) } label: { Image(systemName: "arrow.up") }
                  .disabled(index == 0).help("上移").accessibilityLabel("上移\(item.title)")
                Button { items.swapAt(index, index + 1) } label: { Image(systemName: "arrow.down") }
                  .disabled(index == items.count - 1).help("下移").accessibilityLabel("下移\(item.title)")
                Button { items.remove(at: index) } label: { Image(systemName: "minus.circle") }
                  .help("从片单移除").accessibilityLabel("移除\(item.title)")
              }.buttonStyle(.borderless).padding(.vertical, 8)
              Divider()
            }
          }
        }
      }
      if items.count == 100 { Text("片单已满 100 部").font(.caption).foregroundStyle(Theme.secondary) }
    }
  }

  private var candidates: some View {
    VStack(alignment: .leading, spacing: 10) {
      Text("从豆瓣已看挑选").font(.headline)
      DoubanFilters(model: source)
      if let error = source.error { Text(error).font(.callout).foregroundStyle(Theme.accent) }
      ScrollView {
        if let result = source.result {
          if result.items.isEmpty {
            Text("没有匹配的作品").font(.callout).foregroundStyle(Theme.secondary)
              .frame(maxWidth: .infinity, minHeight: 110)
          }
          LazyVStack(spacing: 0) {
            ForEach(result.items) { item in
              let included = items.contains { $0.id == item.id }
              Button {
                if let index = items.firstIndex(where: { $0.id == item.id }) { items.remove(at: index) }
                else { items.append(item) }
              } label: {
                HStack(spacing: 12) {
                  VStack(alignment: .leading, spacing: 4) {
                    Text(item.title).font(.callout.weight(.medium)).lineLimit(2)
                    Text("\(item.typeLabel) · \(item.ratingLabel) · \(item.date ?? "日期未知")")
                      .font(.caption).foregroundStyle(Theme.secondary)
                  }
                  Spacer(minLength: 0)
                  Image(systemName: included ? "checkmark.circle.fill" : "plus.circle").foregroundStyle(Theme.accent)
                }.padding(.vertical, 8).contentShape(Rectangle())
              }.buttonStyle(.plain).disabled(!included && items.count == 100)
                .accessibilityLabel(included ? "移除\(item.title)" : "加入\(item.title)")
              Divider()
            }
          }
        } else if source.loading { ProgressView().frame(maxWidth: .infinity, minHeight: 110) }
      }
      HStack {
        if source.error != nil { Button("重试") { loadPage(source.retryPage) } }
        Spacer()
        let page = source.result?.page ?? 1
        let pages = source.result?.pages ?? 1
        Button("上一页") { loadPage(page - 1) }.disabled(source.loading || page <= 1)
        Text("\(page) / \(pages)").font(.caption.monospacedDigit())
        Button("下一页") { loadPage(page + 1) }.disabled(source.loading || page >= pages)
      }
    }
  }

  private func loadPage(_ page: Int) {
    Task { if let client = app.client { await source.load(client, page: page) } }
  }

  private func save() async {
    guard let client = app.client, !saving else { return }
    saving = true
    defer { saving = false }
    do {
      let result: DoubanCollection = try await client.send("api/douban/collections/\(draft.id)", method: "PUT", fields: [
        "title": title, "itemIds": items.map(\.id), "revision": draft.revision
      ])
      guard app.authenticated else { return }
      onSave(result)
      dismiss()
    } catch { self.error = error.localizedDescription }
  }
}
