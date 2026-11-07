import Foundation

public struct ViewingWork: Decodable, Identifiable {
  public let key: String
  public let kind: String
  public let mediaId: String
  public let type: String
  public let title: String
  public let originalTitle: String
  public let year: Int?
  public let providerIds: [String: String]
  public let identityConflict: Bool
  public let posterPath: String?
  public let overview: String?
  public let genres: [String]
  public let metadataAt: String?
  public var id: String { key }
}

public struct LibraryMatch: Decodable {
  public struct Source: Decodable, Identifiable {
    public let item: Media
    public let cache: Dataset
    public var id: String { item.key }
  }
  public let state: String
  public let sources: [Source]
  public let complete: Bool
  public let message: String
}

public struct TraktDetail: Decodable {
  public let work: ViewingWork
  public let library: LibraryMatch
  public let collection: String
  public let records: [TraktItem]
  public let total: Int
  public let page: Int
  public let pages: Int
  public let counts: [String: Int]
  public let updatedAt: String?
  public let metadataError: String?
}
