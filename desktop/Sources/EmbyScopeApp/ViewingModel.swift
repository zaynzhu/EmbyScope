import Foundation
import Observation
import EmbyScopeCore

struct TraktSelection: Identifiable {
  let id: String
  let title: String
}

@MainActor @Observable
final class ViewingModel {
  var selection: TraktSelection?
  var detail: TraktDetail?
  var collection = "recent"
  var page = 1
  var loading = false
  var error: String?
  private var generation = 0

  func clear() {
    generation += 1
    selection = nil; detail = nil; error = nil; loading = false
    collection = "recent"; page = 1
  }
  func select(key: String, title: String) {
    clear()
    selection = TraktSelection(id: key, title: title)
  }
  func load(_ client: APIClient, refresh: Bool = false) async {
    guard let selected = selection else { return }
    generation += 1
    let request = generation
    let filters = [collection, String(page)]
    loading = true
    defer { if request == generation { loading = false } }
    do {
      let query = ["collection": collection, "page": String(page), "refresh": String(refresh)]
      let data = try await client.data("api/trakt/details/\(selected.id)", query: query, image: refresh)
      let result = try JSONDecoder().decode(TraktDetail.self, from: data)
      guard !Task.isCancelled, request == generation, selection?.id == selected.id, filters == [collection, String(page)] else { return }
      detail = result; page = result.page; error = nil
    } catch {
      guard !Task.isCancelled, request == generation, selection?.id == selected.id else { return }
      self.error = error.localizedDescription
    }
  }
}
