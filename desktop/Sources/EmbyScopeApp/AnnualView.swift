import SwiftUI
import EmbyScopeCore

struct AnnualView: View {
  @Environment(AppModel.self) private var app
  @State private var year = ""
  @State private var result: AnnualReport?
  @State private var error: String?
  @State private var years: [String] = []
  @State private var sharing: AnnualReport?

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      HStack {
        SectionTitle(title: "年度观影报告", subtitle: "按作品统计全年，点击月份查看当月记录")
        Spacer()
        Picker("年份", selection: Binding(get: { year.isEmpty ? result?.year ?? "" : year }, set: { year = $0 })) {
          if year.isEmpty && result == nil { Text("今年").tag("") }
          ForEach(years, id: \.self) { Text($0).tag($0) }
        }.frame(width: 146)
        Button("刷新报告") { app.reportRevision += 1 }
        Button("分享长图", systemImage: "square.and.arrow.up") { sharing = result }.disabled(result?.isEmpty != false)
      }
      if let error { Text(error).foregroundStyle(Theme.accent) }
      if let report = result {
        ScrollView {
          VStack(alignment: .leading, spacing: 18) {
            if report.isEmpty {
              EmptyState(title: "\(report.year) 年没有可统计的记录", message: "可以切换年份，或在豆瓣已看、Trakt 观看中同步记录。")
            } else {
              HStack(spacing: 14) {
                summary("Trakt 观看", report.trakt, color: Theme.text)
                summary("豆瓣已看", report.douban, color: Theme.accent)
              }
              trend(report)
              HStack(alignment: .top, spacing: 16) {
                distribution(report).frame(width: 320)
                favorites(report)
              }
            }
            ReviewNote(timeZone: report.timeZone, trakt: report.ignoredTraktDates, douban: report.ignoredDoubanDates)
          }.frame(maxWidth: .infinity, alignment: .leading)
        }
      } else if error == nil { ProgressView("正在整理本地记录…").frame(maxWidth: .infinity, maxHeight: .infinity) }
      Spacer(minLength: 0)
    }.padding(28)
      .sheet(item: $sharing) { report in ArtworkPreview(artwork: .annual(report)) }
      .task(id: [year, String(app.reportRevision)]) {
        guard let client = app.client else { return }
        result = nil; error = nil
        do {
          let data: AnnualReport = try await client.get("api/viewing/yearly", query: ["year": year, "timeZone": TimeZone.current.identifier])
          guard !Task.isCancelled else { return }
          years = data.years; result = data
        } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
      }
      .onReceive(NotificationCenter.default.publisher(for: .NSCalendarDayChanged)) { _ in app.reportRevision += 1 }
  }

  private func summary(_ title: String, _ totals: AnnualReport.Totals, color: Color) -> some View {
    HStack(spacing: 16) {
      Text("\(totals.total)").font(.system(size: 40, weight: .semibold, design: .rounded)).monospacedDigit().foregroundStyle(color)
      VStack(alignment: .leading, spacing: 6) {
        Text(title).font(.headline)
        Text(totals.total > 0 ? totals.details : "本年暂无记录").font(.callout).foregroundStyle(Theme.secondary)
      }
      Spacer()
    }.padding(20).background(Theme.surface, in: RoundedRectangle(cornerRadius: 14))
  }

  private func trend(_ report: AnnualReport) -> some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack {
        Text("每月看过").font(.headline)
        Spacer()
        Label("Trakt", systemImage: "circle.fill").foregroundStyle(Theme.text)
        Label("豆瓣", systemImage: "circle.fill").foregroundStyle(Theme.accent)
      }.font(.caption)
      HStack(alignment: .bottom, spacing: 6) {
        ForEach(report.months) { month in
          Button {
            app.monthly.month = month.id
            app.monthly.traktPage = 1; app.monthly.doubanPage = 1
            app.navigate(to: .monthly)
          } label: {
            VStack(spacing: 8) {
              HStack(alignment: .bottom, spacing: 4) {
                bar(month.trakt, of: report.peak, color: Theme.text)
                bar(month.douban, of: report.peak, color: Theme.accent)
              }
              Text("\(month.number) 月").font(.caption).foregroundStyle(Theme.secondary)
            }.frame(maxWidth: .infinity, minHeight: 134, alignment: .bottom).contentShape(Rectangle())
          }.buttonStyle(.plain)
            .accessibilityLabel("\(month.number) 月，Trakt \(month.trakt) 部，豆瓣 \(month.douban) 部，查看当月")
        }
      }
      Text("每个来源分别去重，同一部剧跨月观看会在对应月份分别出现。").font(.caption).foregroundStyle(Theme.secondary)
    }.padding(20).background(Theme.surface, in: RoundedRectangle(cornerRadius: 14))
  }

  private func bar(_ value: Int, of peak: Int, color: Color) -> some View {
    VStack(spacing: 4) {
      Text("\(value)").font(.caption2.monospacedDigit()).lineLimit(1).minimumScaleFactor(0.65)
      RoundedRectangle(cornerRadius: 3).fill(value == 0 ? Theme.line : color)
        .frame(width: 14, height: max(2, CGFloat(value) * 88 / CGFloat(peak)))
    }.foregroundStyle(color).frame(maxWidth: 32)
  }

  private func distribution(_ report: AnnualReport) -> some View {
    VStack(alignment: .leading, spacing: 14) {
      Text("我的豆瓣评分").font(.headline)
      ForEach(report.ratings.indices.reversed(), id: \.self) { stars in
        HStack {
          Text(stars == 0 ? "未评分" : "\(stars) 星").frame(width: 48, alignment: .leading)
          ProgressView(value: Double(report.ratings[stars]), total: Double(max(1, report.douban.total))).tint(Theme.accent)
          Text("\(report.ratings[stars])").monospacedDigit().frame(minWidth: 35, alignment: .trailing)
        }.font(.callout)
      }
    }.padding(20).background(Theme.surface, in: RoundedRectangle(cornerRadius: 14))
  }

  private func favorites(_ report: AnnualReport) -> some View {
    VStack(alignment: .leading, spacing: 12) {
      Text("年度最爱").font(.headline)
      Text("我的豆瓣四、五星作品，按星级和标记日期倒序取前十。").font(.caption).foregroundStyle(Theme.secondary)
      if report.favorites.isEmpty { Text("这一年没有四星以上的评分记录。").font(.callout) }
      ForEach(Array(report.favorites.enumerated()), id: \.element.id) { index, item in
        Button { Task { await app.openDouban(id: item.id) } } label: {
          HStack(spacing: 10) {
            Text(String(format: "%02d", index + 1)).font(.callout.monospacedDigit()).foregroundStyle(Theme.secondary)
            Text(item.title).lineLimit(1)
            Spacer()
            Text("\(item.rating) ★").foregroundStyle(Theme.accent)
            Image(systemName: "chevron.right").font(.caption2)
          }.contentShape(Rectangle())
        }.buttonStyle(.plain)
      }
    }.padding(20).frame(maxWidth: .infinity, alignment: .leading).background(Theme.surface, in: RoundedRectangle(cornerRadius: 14))
  }
}

struct ReviewNote: View {
  let timeZone: String
  let trakt: Int
  let douban: Int
  var body: some View {
    VStack(alignment: .leading, spacing: 5) {
      Text("仅统计本机快照。Trakt 最近历史只覆盖一页，全部已看通常只有最后观看时间，按 \(timeZone) 换算。看过单集不代表看完整剧。豆瓣采用标记已看的日期。")
      if trakt + douban > 0 { Text("已排除缺失、异常和未来日期的记录，Trakt \(trakt) 条，豆瓣 \(douban) 条。") }
    }.font(.caption).foregroundStyle(Theme.secondary)
  }
}
