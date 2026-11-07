import Foundation
import Observation
import EmbyScopeCore

@MainActor @Observable
final class SearchModel {
  var query = ""
  var libraryPage = 1
  var traktPage = 1
  var doubanPage = 1
  var result: UnifiedSearchResult?
  var loading = false
  var error: String?
  var revision = 0
  private var generation = 0
  private var loadedQuery = ""
  func clear() {
    generation += 1
    query = ""; loadedQuery = ""; result = nil; loading = false; error = nil
    libraryPage = 1; traktPage = 1; doubanPage = 1
  }
  func load(_ client: APIClient) async {
    if loadedQuery != query { loadedQuery = query; result = nil; libraryPage = 1; traktPage = 1; doubanPage = 1 }
    generation += 1
    let request = generation
    let parameters = ["q": query, "libraryPage": String(libraryPage), "traktPage": String(traktPage), "doubanPage": String(doubanPage)]
    loading = true
    defer { if request == generation { loading = false } }
    do {
      let value: UnifiedSearchResult = try await client.get("api/viewing/search", query: parameters)
      guard !Task.isCancelled, request == generation, query == parameters["q"], String(libraryPage) == parameters["libraryPage"], String(traktPage) == parameters["traktPage"], String(doubanPage) == parameters["doubanPage"] else { return }
      result = value; libraryPage = value.library.page; traktPage = value.trakt.page; doubanPage = value.douban.page; error = nil
    } catch {
      guard !Task.isCancelled, request == generation else { return }
      self.error = error.localizedDescription
    }
  }
}
