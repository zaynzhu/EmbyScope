import SwiftUI
import EmbyScopeCore

struct AnniversaryView: View {
  @Environment(AppModel.self) private var app
  @State private var page = 1
  @State private var result: AnniversaryList?
  @State private var error: String?
  var body: some View {
    VStack(alignment: .leading, spacing: 18) {
      HStack {
        SectionTitle(title: "历史上的今天", subtitle: "看看往年这一天，留下了哪些观看记录和短评")
        Spacer()
        if let date = result?.today { Text(date).font(.headline.monospacedDigit()).foregroundStyle(Theme.accent) }
        Button("刷新回忆") { app.reportRevision += 1 }
      }
      if let error { Text(error).foregroundStyle(Theme.accent) }
      if let list = result {
        ScrollView {
          LazyVStack(alignment: .leading, spacing: 14) {
            if list.items.isEmpty {
              EmptyState(title: "往年这一天没有记录", message: "可以打开月度回顾，找找其他日子看过的作品。")
              Button("打开月度回顾") { app.navigate(to: .monthly) }
            }
            ForEach(list.items) { item in
              Button {
                if item.source == "trakt" { app.viewing.select(key: item.key, title: item.title) }
                else { Task { await app.openDouban(id: item.key) } }
              } label: {
                HStack(alignment: .top, spacing: 20) {
                  Text(String(item.date.prefix(4))).font(.system(size: 26, weight: .semibold, design: .rounded)).foregroundStyle(Theme.accent)
                  VStack(alignment: .leading, spacing: 8) {
                    Text(item.title).font(.headline)
                    Text(item.subtitle).font(.caption).foregroundStyle(Theme.secondary)
                    if let comment = item.comment { Text(comment).font(.callout).lineLimit(5) }
                  }.multilineTextAlignment(.leading)
                  Spacer()
                  Image(systemName: "chevron.right").foregroundStyle(Theme.secondary)
                }.padding(20).background(Theme.surface, in: RoundedRectangle(cornerRadius: 14)).contentShape(Rectangle())
              }.buttonStyle(.plain)
            }
          }.frame(maxWidth: .infinity, alignment: .leading)
        }
        ReviewNote(timeZone: list.timeZone, trakt: list.ignoredTraktDates, douban: list.ignoredDoubanDates)
        HStack {
          Text("共 \(list.total) 条回忆").font(.caption)
          Spacer()
          Button("上一页") { page -= 1 }.disabled(page <= 1)
          Text("\(list.page) / \(list.pages)").font(.caption)
          Button("下一页") { page += 1 }.disabled(page >= list.pages)
        }
      } else if error == nil { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
    }.padding(28)
      .task(id: [page, app.reportRevision]) {
        guard let client = app.client else { return }
        result = nil; error = nil
        do {
          let value: AnniversaryList = try await client.get("api/viewing/anniversaries", query: ["timeZone": TimeZone.current.identifier, "page": String(page)])
          guard !Task.isCancelled else { return }
          result = value; page = value.page
        } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
      }
      .onReceive(NotificationCenter.default.publisher(for: .NSCalendarDayChanged)) { _ in
        page = 1; app.reportRevision += 1
      }
  }
}
