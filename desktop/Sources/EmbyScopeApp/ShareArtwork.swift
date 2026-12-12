import SwiftUI
import AppKit
import ImageIO
import UniformTypeIdentifiers
import EmbyScopeCore

enum ShareArtwork {
  case annual(AnnualReport)
  case collection(DoubanCollection)

  var title: String {
    switch self {
    case .annual(let report): return "\(report.year) 年度观影报告"
    case .collection(let list): return list.title
    }
  }
  var entries: [DoubanItem] {
    guard case .collection(let list) = self else { return [] }
    return Array(list.items.prefix(10))
  }
  var filename: String {
    let safe = title.components(separatedBy: CharacterSet(charactersIn: "/:").union(.newlines)).joined(separator: "-")
    return "映览-" + String(safe.prefix(48)) + ".png"
  }
  @MainActor func png(covers: [String: CGImage] = [:]) -> Data? {
    let poster = SharePoster(artwork: self, covers: covers)
      .environment(\.colorScheme, .light).environment(\.locale, Locale(identifier: "zh_CN"))
    let renderer = ImageRenderer(content: poster)
    renderer.scale = 2
    renderer.isOpaque = true
    guard let image = renderer.cgImage else { return nil }
    return NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])
  }
}

struct ArtworkPreview: View {
  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss
  let artwork: ShareArtwork
  @State private var png: Data?
  @State private var image: NSImage?
  @State private var status = ""
  @State private var error: String?

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      HStack {
        Text("分享预览").font(.title2.bold())
        Spacer()
        Button("完成") { dismiss() }.keyboardShortcut(.cancelAction)
      }
      if let png, let image {
        ScrollView {
          Image(nsImage: image).resizable().interpolation(.high).scaledToFit()
            .frame(width: 466).shadow(color: .black.opacity(0.12), radius: 8, y: 3).padding(14)
        }.frame(maxWidth: .infinity).background(Theme.line, in: RoundedRectangle(cornerRadius: 12))
        Text(status).font(.caption).foregroundStyle(Theme.secondary)
        HStack {
          Button("复制图片", systemImage: "doc.on.doc") {
            NSPasteboard.general.clearContents()
            if NSPasteboard.general.setData(png, forType: .png) { status = "图片已复制到剪贴板" }
            else { error = "复制失败，请尝试另存为文件。" }
          }
          ShareLink(item: Image(nsImage: image), preview: SharePreview(artwork.title, image: Image(nsImage: image))) {
            Label("系统分享", systemImage: "square.and.arrow.up")
          }
          Spacer()
          Button("保存 PNG", systemImage: "arrow.down.to.line") { save(png) }.buttonStyle(GoldButton())
        }
      } else if error == nil {
        ProgressView("正在制作图片…").frame(maxWidth: .infinity, maxHeight: .infinity)
      }
      if let error { Text(error).font(.caption).foregroundStyle(Theme.accent) }
    }.padding(22).frame(width: 568, height: 608).background(Theme.background)
      .task { await render() }
  }

  private func render() async {
    var covers: [String: CGImage] = [:]
    for item in artwork.entries {
      guard !Task.isCancelled, let client = app.client else { return }
      // 只读取本机已缓存的图片，不启动下载、上传或后台补图。
      guard let bytes = try? await client.data("api/douban/items/\(item.id)/poster", query: ["cached": "true"], image: true) else { continue }
      covers[item.id] = await Task.detached(priority: .utility) { () -> CGImage? in
        guard let source = CGImageSourceCreateWithData(bytes as CFData, nil) else { return nil }
        return CGImageSourceCreateThumbnailAtIndex(source, 0, [
          kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceThumbnailMaxPixelSize: 480,
          kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceShouldCacheImmediately: true
        ] as CFDictionary)
      }.value
    }
    guard !Task.isCancelled else { return }
    guard let data = artwork.png(covers: covers), let image = NSImage(data: data) else {
      error = "图片生成失败，请关闭预览后重试。"
      return
    }
    switch artwork {
    case .annual: status = "包含年度统计和高分作品，未包含短评、账号或服务器信息。"
    case .collection:
      let missing = artwork.entries.count - covers.count
      status = "按当前顺序展示前 \(artwork.entries.count) 部作品" + (missing == 0 ? "。" : "，\(missing) 张未缓存的封面使用插画。")
    }
    self.png = data; self.image = image
  }

  private func save(_ data: Data) {
    let panel = NSSavePanel()
    panel.allowedContentTypes = [.png]
    panel.nameFieldStringValue = artwork.filename
    panel.canCreateDirectories = true
    guard panel.runModal() == .OK, let url = panel.url else { return }
    do {
      try data.write(to: url, options: .atomic)
      error = nil; status = "已保存 \(url.lastPathComponent)"
    } catch { self.error = error.localizedDescription }
  }
}
