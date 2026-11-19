import SwiftUI
import EmbyScopeCore

struct DoubanDrawView: View {
  @Environment(AppModel.self) private var app
  @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
  @State private var rating = 5
  @State private var count = 1
  @State private var round: UUID?
  @State private var result: DoubanDraw?
  @State private var turning = false
  @State private var faceUp = 0
  @State private var showNotes = false
  @State private var error: String?

  private var reduceMotion: Bool { systemReduceMotion || app.reduceMotion }

  var body: some View {
    VStack(alignment: .leading, spacing: 20) {
      SectionTitle(title: "回忆抽卡", subtitle: "从豆瓣已看里随机翻出几部，看看当时留下了什么。")
      HStack(spacing: 18) {
        Picker("豆瓣星级", selection: $rating) {
          ForEach((1...5).reversed(), id: \.self) { Text("\($0) 星").tag($0) }
        }.fixedSize().disabled(turning)
        Picker("抽卡数量", selection: $count) {
          ForEach([1, 3, 5], id: \.self) { Text("\($0) 张").tag($0) }
        }.pickerStyle(.segmented).frame(width: 198).disabled(turning)
        Spacer()
        if turning { ProgressView().controlSize(.small) }
        Button {
          reset()
          turning = true
          round = UUID()
        } label: {
          Label(turning ? "正在翻卡…" : result == nil ? "抽卡" : "再抽一次", systemImage: "sparkles")
        }.buttonStyle(.borderedProminent).disabled(turning || app.client == nil)
      }
      if let error { Text(error).font(.callout).foregroundStyle(Theme.accent) }
      if let result, result.total > 0, result.items.count < count {
        Text("只有 \(result.total) 部 \(rating) 星作品，已全部翻出。").font(.callout).foregroundStyle(Theme.secondary)
      }
      if result?.items.isEmpty == true {
        EmptyState(title: "还没有 \(rating) 星作品", message: "换个星级，或先在设置中同步豆瓣已看。")
          .frame(maxHeight: .infinity)
      } else {
        ScrollView {
          let cards = result.map { $0.items.map(Optional.some) } ?? Array(repeating: nil, count: count)
          HStack(alignment: .top, spacing: 14) {
            ForEach(cards.indices, id: \.self) { index in
              DoubanMemoryCard(item: cards[index], rating: rating, faceUp: index < faceUp, showNotes: showNotes, reduceMotion: reduceMotion)
                .frame(maxWidth: 218)
            }
          }.frame(maxWidth: .infinity).padding(.vertical, 16)
        }
      }
    }
    .padding(28)
    .onChange(of: rating) { _, _ in reset() }
    .onChange(of: count) { _, _ in reset() }
    .task(id: round) {
      guard round != nil, let client = app.client else { return }
      await draw(client)
    }
  }

  private func reset() {
    result = nil
    faceUp = 0
    showNotes = false
    error = nil
  }

  private func draw(_ client: APIClient) async {
    defer { turning = false }
    do {
      let next: DoubanDraw = try await client.get("api/douban/draw", query: ["rating": String(rating), "count": String(count)])
      try Task.checkCancellation()
      result = next
      guard !next.items.isEmpty else { return }
      if reduceMotion {
        faceUp = next.items.count
        showNotes = true
        return
      }
      // 先摆出牌背，再依次翻开，等海报和片名出现后淡入当时的记录。
      for index in next.items.indices {
        try await Task.sleep(for: .milliseconds(index == 0 ? 150 : 110))
        faceUp = index + 1
      }
      try await Task.sleep(for: .milliseconds(440))
      withAnimation(.easeOut(duration: 0.24)) { showNotes = true }
    } catch {
      if !Task.isCancelled { self.error = error.localizedDescription }
    }
  }
}

private struct DoubanMemoryCard: View {
  @Environment(AppModel.self) private var app
  let item: DoubanItem?
  let rating: Int
  let faceUp: Bool
  let showNotes: Bool
  let reduceMotion: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      ZStack {
        back
          .rotation3DEffect(.degrees(faceUp ? 90 : 0), axis: (x: 0, y: 1, z: 0))
          .opacity(faceUp ? 0 : 1)
          .animation(reduceMotion ? nil : .easeIn(duration: 0.19), value: faceUp)
          .accessibilityHidden(true)
        if let item {
          DoubanPoster(item: item).clipShape(RoundedRectangle(cornerRadius: 12))
            .rotation3DEffect(.degrees(faceUp ? 0 : -90), axis: (x: 0, y: 1, z: 0))
            .opacity(faceUp ? 1 : 0)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.25).delay(0.18), value: faceUp)
            .accessibilityHidden(!faceUp)
        }
      }.aspectRatio(2.0 / 3, contentMode: .fit)
      if faceUp, let item {
        Text(item.title).font(.headline).lineLimit(2)
          .transition(.opacity.animation(reduceMotion ? nil : .easeOut(duration: 0.2).delay(0.2)))
      }
      if showNotes, let item { notes(item).transition(.opacity) }
    }
  }

  private var back: some View {
    RoundedRectangle(cornerRadius: 12).fill(Color(red: 0.24, green: 0.16, blue: 0.12))
      .overlay {
        RoundedRectangle(cornerRadius: 8).strokeBorder(Theme.gold.opacity(0.48), lineWidth: 1).padding(9)
      }
      .overlay {
        VStack(spacing: 16) {
          Image(systemName: "film").font(.system(size: 35, weight: .ultraLight))
          Text(String(repeating: "★", count: rating)).font(.system(size: 10, weight: .medium)).tracking(4)
        }.foregroundStyle(Theme.gold)
      }
  }

  private func notes(_ item: DoubanItem) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(item.ratingLabel).font(.caption.weight(.semibold)).foregroundStyle(Theme.accent)
      Text(item.date.map { "标记于 \($0)" } ?? "标记日期未知")
        .font(.caption.monospacedDigit()).foregroundStyle(Theme.secondary)
      if item.commentNeedsReview {
        Text("迁入的短评待核对，原文见详情。").font(.caption).foregroundStyle(Theme.secondary)
      } else if let comment = item.comment, !comment.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        Text("“\(comment)”").font(.callout).lineLimit(5).foregroundStyle(Theme.text)
      }
      Button("查看原记录") { app.doubanSelection = item }.buttonStyle(.link)
        .accessibilityLabel("查看\(item.title)的原记录")
    }
  }
}
