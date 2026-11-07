import Foundation
import Observation
import EmbyScopeCore

@MainActor @Observable
final class WatchlistModel {
  var result: WatchlistResponse?
  var query = ""
  var page = 1
  var loading = false
  var saving = false
  var error: String?
  var revision = 0
  private var generation = 0
  private var mutationGeneration = 0
  private var loadedQuery = ""
  func clear() {
    generation += 1; mutationGeneration += 1; revision += 1
    result = nil; query = ""; loadedQuery = ""; page = 1; error = nil; loading = false; saving = false
  }
  func load(_ client: APIClient) async {
    if loadedQuery != query { loadedQuery = query; page = 1; result = nil }
    generation += 1
    let request = generation
    let filters = [query, String(page)]
    loading = true
    defer { if request == generation { loading = false } }
    do {
      let value: WatchlistResponse = try await client.get("api/viewing/watchlist", query: ["q": query, "page": String(page)])
      guard !Task.isCancelled, request == generation, filters == [query, String(page)] else { return }
      result = value; page = value.page; error = nil
    } catch {
      guard !Task.isCancelled, request == generation else { return }
      self.error = error.localizedDescription
    }
  }
  func save(_ client: APIClient, id: String? = nil, method: String = "POST", fields: [String: Any]) async -> Bool {
    guard !saving else { return false }
    mutationGeneration += 1
    let request = mutationGeneration
    saving = true
    defer { if request == mutationGeneration { saving = false } }
    do {
      let path = "api/viewing/watchlist" + (id.map { "/\($0)" } ?? "")
      if method == "POST" { let _: WatchlistAdded = try await client.send(path, fields: fields) }
      else { let _: OK = try await client.send(path, method: method, fields: fields) }
      guard !Task.isCancelled, request == mutationGeneration else { return false }
      generation += 1; loading = false; error = nil; revision += 1
      return true
    } catch {
      guard !Task.isCancelled, request == mutationGeneration else { return false }
      self.error = error.localizedDescription
      return false
    }
  }
}
