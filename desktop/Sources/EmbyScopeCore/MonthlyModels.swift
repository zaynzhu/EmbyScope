import Foundation

public struct MonthlyPage<T: Decodable>: Decodable {
  public let items: [T]
  public let total: Int
  public let page: Int
  public let pages: Int
  public let movies: Int
  public let series: Int
}
public struct MonthlyReview: Decodable {
  public struct WorkEntry: Decodable, Identifiable {
    public let work: ViewingWork
    public let date: String
    public var id: String { work.key }
  }
  public struct Snapshot: Decodable {
    public let kind: String
    public let updatedAt: String
  }
  public let month: String
  public let timeZone: String
  public let months: [String]
  public let trakt: MonthlyPage<WorkEntry>
  public let douban: MonthlyPage<DoubanItem>
  public let snapshots: [Snapshot]
  public let ignoredTraktDates: Int
  public let ignoredDoubanDates: Int
  public let note: String
}
