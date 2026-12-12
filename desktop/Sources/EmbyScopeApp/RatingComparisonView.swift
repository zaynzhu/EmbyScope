import SwiftUI
import EmbyScopeCore

struct RatingComparisonView: View {
  @Environment(AppModel.self) private var app
  let item: DoubanItem
  @State private var result: RatingComparison?
  @State private var linking = false
  @State private var reading: String?
  @State private var error: String?
  private var path: String { "api/viewing/ratings/\(item.id)" }

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack {
        Text("评分对照").font(.headline)
        Spacer()
        Button(result?.link == nil ? "关联作品" : "管理关联", systemImage: "link") { linking = true }
          .disabled(result == nil || reading != nil)
      }
      HStack(alignment: .top, spacing: 14) {
        VStack(alignment: .leading, spacing: 6) {
          Text("我的豆瓣评分").font(.caption).foregroundStyle(Theme.secondary)
          Text((result?.personal ?? item.rating).map { "\($0) / 5" } ?? "未评分").font(.title2.bold()).foregroundStyle(Theme.accent)
          Text(item.date ?? "标记日期未知").font(.caption2).foregroundStyle(Theme.secondary)
        }.frame(maxWidth: .infinity, alignment: .leading)
        score("豆瓣均分", result?.douban, source: "douban")
        score("TMDB 均分", result?.tmdb, source: "tmdb")
      }
      if let result {
        if let link = result.link { Text("已关联 · \(link.title) · \(link.identity)").font(.caption) }
        if let hint = result.tmdbHint { Text(hint).font(.caption).foregroundStyle(Theme.secondary) }
        Text(result.offline ? "离线时仅显示本机已有的评分。" : "点读取时按作品编号向对应服务查询，均分在本机缓存 24 小时。")
          .font(.caption).foregroundStyle(Theme.secondary)
      }
      if let error { Text(error).font(.caption).foregroundStyle(Theme.accent) }
    }.padding(16).background(Theme.surface, in: RoundedRectangle(cornerRadius: 12))
      .task(id: app.watchlist.revision) {
        guard let client = app.client else { return }
        result = nil; error = nil
        do {
          let value: RatingComparison = try await client.get(path)
          if !Task.isCancelled { result = value }
        } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
      }
      .sheet(isPresented: $linking) {
        WorkLinkEditor(title: item.title, kind: "douban", key: item.id, type: item.type, link: result?.link)
      }
  }

  private func score(_ title: String, _ score: RatingComparison.Score?, source: String) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(title).font(.caption).foregroundStyle(Theme.secondary)
      Text(score?.label ?? (source == "douban" ? item.averageRating.map { String(format: "%.1f / 10", $0) } : nil) ?? "—")
        .font(.title2.bold()).monospacedDigit()
      if let date = score?.checkedAt {
        Text("读取于 \(displayDate(date))").font(.caption2).foregroundStyle(Theme.secondary)
      } else if source == "douban" && item.averageRating != nil {
        Text("来自迁入记录").font(.caption2).foregroundStyle(Theme.secondary)
      }
      if score?.canRefresh == true, result?.offline == false, source == "douban" || result?.configured == true {
        Button(reading == source ? "正在读取…" : "读取\(title)") { refresh(source) }
          .controlSize(.small).disabled(reading != nil)
      }
    }.frame(maxWidth: .infinity, alignment: .leading)
  }

  private func refresh(_ source: String) {
    guard let client = app.client, reading == nil else { return }
    reading = source; error = nil
    Task {
      defer { reading = nil }
      do {
        let body = try JSONSerialization.data(withJSONObject: ["source": source])
        let data = try await client.data(path, method: "POST", body: body, image: true)
        result = try JSONDecoder().decode(RatingComparison.self, from: data)
      } catch { self.error = error.localizedDescription }
    }
  }
}
