import Foundation

public struct CacheSummary: Decodable {
  public struct Category: Decodable, Identifiable {
    public let id: String
    public let count: Int
    public let bytes: Int64
    public let removable: Int
    public let busy: Bool
    public var name: String {
      ["emby": "Emby 海报", "douban": "豆瓣海报", "trakt": "Trakt 海报", "resources": "Emby 资源位置详情",
       "snapshots": "Emby 片库与状态快照", "watched": "Trakt 观看快照", "marked": "豆瓣已看记录"][id] ?? id
    }
    public var label: String {
      if busy { return "正在更新" }
      if removable > 0 { return "可清理 \(removable) 条" }
      return count == 0 ? "暂无数据" : "保留"
    }
  }
  public let categories: [Category]
  public let databaseBytes: Int64
  public let reusableBytes: Int64
  public static func size(_ bytes: Int64) -> String {
    bytes == 0 ? "0 字节" : ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file)
  }
}
