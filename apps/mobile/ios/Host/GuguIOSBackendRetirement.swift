import Foundation

extension GuguIOSNativeBackend {
    /// Local stop only. A sealed OwnerSession deliberately rejects ordinary
    /// credentials, so no ordinary heartbeat/lease/device HTTP is initiated here.
    func quiesceForRetirement(_ expected: GuguIOSHostBinding, completion: @escaping (Result<Void, Error>) -> Void) {
        queue.async { self.quiesce(expected, completion: completion) }
    }

    /// The sign-in has left this phone: the same local stop, and the owner is forgotten, so the next configuration (of any
    /// account, this one included) starts a new host. Does not wait for the stop: a sign-out is not held by the network.
    func abandonForLocalExit() {
        sync {
            guard let binding else { return }
            quiesce(binding) { _ in }
            self.binding = nil; healthError = nil
        }
    }

    private func quiesce(_ expected: GuguIOSHostBinding, completion: @escaping (Result<Void, Error>) -> Void) {
        if binding != expected {
            do { try lifecycle.stop(binding: expected); completion(.success(())) }
            catch { completion(.failure(error)) }
            return
        }
        sealForNativeRetirement()
        let group = DispatchGroup(); var first: Error?
        group.enter()
        if let scheduler { scheduler.quiesce { result in self.queue.async {
            if case .failure(let error) = result { first = error }; group.leave()
        } } } else {
            do { try lifecycle.stop(binding: expected) } catch { first = error }; group.leave()
        }
        group.enter(); if let remote { remote.close { group.leave() } } else { group.leave() }
        group.enter(); if heartbeatRunning { heartbeatWaiters.append { group.leave() } } else { group.leave() }
        group.notify(queue: queue) { completion(first.map { .failure($0) } ?? .success(())) }
    }
}
