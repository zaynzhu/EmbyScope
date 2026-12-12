import SwiftUI
import EmbyScopeCore

private let INK = Color(red: 0.07, green: 0.18, blue: 0.20)
private let JADE = Color(red: 0.12, green: 0.37, blue: 0.37)
private let CORAL = Color(red: 0.77, green: 0.29, blue: 0.18)
private let AMBER = Color(red: 0.99, green: 0.74, blue: 0.39)
private let PAPER = Color(red: 0.99, green: 0.97, blue: 0.92)

struct SharePoster: View {
  let artwork: ShareArtwork
  let covers: [String: CGImage]

  var body: some View {
    VStack(spacing: 0) {
      header
      switch artwork {
      case .annual(let report): annual(report)
      case .collection: collection
      }
      HStack {
        Text("映 览").font(.system(size: 18, weight: .heavy))
        Text("EmbyScope").font(.system(size: 13, weight: .medium, design: .rounded))
        Spacer()
        Text(artwork.entries.isEmpty ? "年度观影手记" : "我的豆瓣片单").font(.system(size: 13)).tracking(2)
      }.padding(.horizontal, 34).padding(.vertical, 20).foregroundStyle(PAPER).background(INK)
    }.frame(width: 600).fixedSize(horizontal: false, vertical: true)
      .font(.system(size: 15)).foregroundStyle(INK).background(PAPER)
  }

  private var header: some View {
    ZStack(alignment: .leading) {
      INK
      Landscape().frame(width: 258, height: 200).frame(maxWidth: .infinity, alignment: .trailing)
      LinearGradient(stops: [.init(color: INK, location: 0.58), .init(color: INK.opacity(0), location: 0.79)], startPoint: .leading, endPoint: .trailing)
      VStack(alignment: .leading, spacing: 13) {
        switch artwork {
        case .annual(let report):
          Text("我的年度观影报告").font(.system(size: 20, weight: .semibold)).tracking(4).foregroundStyle(AMBER)
          Text(report.year).font(.system(size: 88, weight: .bold, design: .serif)).monospacedDigit()
        case .collection(let list):
          Text("私人放映  /  \(String(format: "%02d", artwork.entries.count)) 部").tracking(3).font(.system(size: 15, weight: .semibold)).foregroundStyle(AMBER)
          Text(list.title).font(.system(size: 37, weight: .bold, design: .serif))
            .lineLimit(list.title.count <= 13 ? 1 : 4).minimumScaleFactor(0.42)
        }
      }.foregroundStyle(PAPER).frame(width: 360, alignment: .leading).padding(.leading, 34)
    }.frame(height: 200).clipped()
  }

  private var collection: some View {
    let entries = artwork.entries
    return VStack(spacing: 0) {
      ForEach(0..<((entries.count + 1) / 2), id: \.self) { row in
        if row > 0 { line }
        HStack(spacing: 22) {
          ForEach((row * 2)..<min(row * 2 + 2, entries.count), id: \.self) { index in
            let item = entries[index]
            HStack(alignment: .top, spacing: 14) {
              Group {
                if let cover = covers[item.id] {
                  Image(decorative: cover, scale: 1).resizable().interpolation(.high).scaledToFill()
                } else {
                  Landscape(index: index)
                }
              }.frame(width: 102, height: 148).clipped().clipShape(RoundedRectangle(cornerRadius: 5))
              VStack(alignment: .leading, spacing: 8) {
                Text(String(format: "%02d", index + 1)).font(.system(size: 37, weight: .semibold, design: .serif))
                  .foregroundStyle(index < 3 ? CORAL : JADE)
                Text(item.title).font(.system(size: 17, weight: .semibold)).lineLimit(4).minimumScaleFactor(0.79)
                if item.type != "Unknown" { Text(item.typeLabel).font(.system(size: 12)).foregroundStyle(INK.opacity(0.67)) }
              }.frame(maxWidth: .infinity, alignment: .leading)
            }.frame(maxWidth: .infinity, minHeight: 148, alignment: .topLeading)
          }
        }.padding(.vertical, 19)
      }
    }.padding(.horizontal, 32).padding(.vertical, 10)
  }

  private var line: some View { Rectangle().fill(INK.opacity(0.15)).frame(height: 1) }

  private func annual(_ report: AnnualReport) -> some View {
    VStack(alignment: .leading, spacing: 23) {
      HStack(alignment: .top, spacing: 24) {
        total("Trakt 观看", report.trakt, JADE)
        total("豆瓣已看", report.douban, CORAL)
      }
      line
      HStack {
        heading("每月看过")
        Spacer()
        Text("●  Trakt").foregroundStyle(JADE)
        Text("●  豆瓣").foregroundStyle(CORAL)
      }
      HStack(alignment: .bottom, spacing: 1) {
        ForEach(report.months) { month in
          VStack(spacing: 8) {
            HStack(alignment: .bottom, spacing: 1) {
              bar(month.trakt, report.peak, JADE)
              bar(month.douban, report.peak, CORAL)
            }
            Text("\(month.number) 月").font(.system(size: 12)).foregroundStyle(INK.opacity(0.74))
          }.frame(maxWidth: .infinity)
        }
      }.frame(maxWidth: .infinity)
      if report.douban.total > 0 {
        line
        heading("我的豆瓣评分")
        VStack(spacing: 9) {
          ForEach(report.ratings.indices.reversed(), id: \.self) { stars in
            HStack(spacing: 12) {
              Text(stars == 0 ? "未评分" : "\(stars) 星").frame(width: 48, alignment: .leading)
              ZStack(alignment: .leading) {
                Capsule().fill(INK.opacity(0.075))
                Capsule().fill(stars == 0 ? INK.opacity(0.30) : CORAL)
                  .frame(width: 390 * CGFloat(report.ratings[stars]) / CGFloat(report.douban.total))
              }.frame(width: 390, height: 9)
              Text("\(report.ratings[stars]) 部").monospacedDigit().frame(maxWidth: .infinity, alignment: .trailing)
            }
          }
        }
      }
      if !report.favorites.isEmpty {
        line
        HStack {
          heading("年度最爱")
          Spacer()
          Text("我的四、五星作品 · 最多十部").font(.system(size: 13)).foregroundStyle(INK.opacity(0.7))
        }
        VStack(spacing: 12) {
          ForEach(Array(report.favorites.enumerated()), id: \.element.id) { index, item in
            HStack(spacing: 16) {
              Text(String(format: "%02d", index + 1)).font(.system(size: 18, weight: .semibold, design: .serif)).foregroundStyle(CORAL)
                .frame(width: 25)
              Text(item.title).font(.system(size: 17, weight: .medium)).lineLimit(2).minimumScaleFactor(0.8)
              Spacer()
              Text(String(repeating: "★", count: min(5, max(0, item.rating)))).foregroundStyle(CORAL).fixedSize()
            }
          }
        }
      }
      line
      Text("基于本机已同步的记录。Trakt 按已看作品、豆瓣按标记日期分别统计。跨月观看的作品在全年仅计一次，剧集含单集观看记录。")
        .font(.system(size: 13)).lineSpacing(4).foregroundStyle(INK.opacity(0.72)).fixedSize(horizontal: false, vertical: true)
    }.padding(34)
  }

  private func heading(_ title: String) -> some View {
    Text(title).font(.system(size: 22, weight: .bold, design: .serif))
  }

  private func bar(_ value: Int, _ peak: Int, _ color: Color) -> some View {
    VStack(spacing: 5) {
      if value > 0 { Text("\(value)").font(.system(size: 11, weight: .medium)).monospacedDigit().lineLimit(1).minimumScaleFactor(0.62) }
      RoundedRectangle(cornerRadius: 2.5).fill(value == 0 ? INK.opacity(0.12) : color)
        .frame(width: 13, height: max(2, 132 * CGFloat(value) / CGFloat(peak)))
    }.foregroundStyle(color).frame(maxWidth: .infinity)
  }

  private func total(_ title: String, _ stats: AnnualReport.Totals, _ color: Color) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(title).font(.system(size: 16, weight: .semibold))
      HStack(alignment: .firstTextBaseline, spacing: 6) {
        Text("\(stats.total)").font(.system(size: 48, weight: .semibold, design: .rounded)).foregroundStyle(color)
        Text("部")
      }
      Text(stats.total > 0 ? stats.details : "本年暂无记录").font(.system(size: 13)).foregroundStyle(INK.opacity(0.72))
    }.frame(maxWidth: .infinity, alignment: .leading)
  }
}

// 缺图时使用本机绘制的山海插画，不以其他作品的海报代替。
private struct Landscape: View {
  var index = 0
  var body: some View {
    Canvas { context, size in
      let w = size.width, h = size.height
      let warm = index % 3 == 1
      let sky = warm ? Color(red: 0.74, green: 0.30, blue: 0.22) : INK
      let back = warm ? INK : JADE
      context.fill(Path(CGRect(origin: .zero, size: size)), with: .color(sky))
      let diameter = min(w * 0.52, h * 0.53)
      let x = CGFloat([0.64, 0.36, 0.56][index % 3]) * w
      let y = h * (index % 2 == 0 ? 0.43 : 0.38)
      let sun = CGRect(x: x - diameter / 2, y: y - diameter / 2, width: diameter, height: diameter)
      context.fill(Path(ellipseIn: sun), with: .color(AMBER))
      for i in 1...3 {
        let inset = -CGFloat(i) * diameter * 0.09
        context.stroke(Path(ellipseIn: sun.insetBy(dx: inset, dy: inset)), with: .color(PAPER.opacity(0.24)), lineWidth: 0.7)
      }
      for i in 0...2 {
        var hill = Path()
        let offset = CGFloat(i) * h * 0.115
        hill.move(to: CGPoint(x: 0, y: h * 0.67 + offset))
        hill.addCurve(to: CGPoint(x: w, y: h * (i == 1 ? 0.71 : 0.44) + offset),
                      control1: CGPoint(x: w * 0.35, y: h * (i == 1 ? 0.29 : 0.81) + offset),
                      control2: CGPoint(x: w * 0.58, y: h * (i == 1 ? 0.82 : 0.42) + offset))
        hill.addLine(to: CGPoint(x: w, y: h)); hill.addLine(to: CGPoint(x: 0, y: h)); hill.closeSubpath()
        context.fill(hill, with: .color([back, AMBER, index % 3 == 2 ? CORAL : INK][i]))
      }
    }
  }
}
