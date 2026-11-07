import Foundation

public struct TodaySnapshot: Decodable {
  public let playback: [TraktItem]
  public let resume: [Media]
  public let next: [TrackingList.Entry]
  public let watchlist: [WatchlistEntry]
  public let nextTotal: Int
  public let watchlistTotal: Int
  public let trackedTotal: Int
  public let savedTotal: Int
  public let updatedAt: String?
}
