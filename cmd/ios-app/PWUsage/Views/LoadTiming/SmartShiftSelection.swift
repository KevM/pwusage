struct SmartShiftSelection: Equatable {
    private(set) var selected: SmartShiftChoiceID
    private(set) var marks: SmartShiftChoiceID
    private(set) var isReturning = false
    private var available: [SmartShiftChoiceID]

    /// `initial` is the choice to open on, when it is one of `choices`; otherwise the first.
    init(choices: [SmartShiftChoice], initial: SmartShiftChoiceID? = nil) {
        let ids = choices.map(\.id)
        available = ids
        selected = initial.flatMap { ids.contains($0) ? $0 : nil } ?? ids.first ?? .now
        marks = selected
    }

    mutating func select(_ id: SmartShiftChoiceID) {
        guard !isReturning, available.contains(id) else { return }
        selected = id
        marks = id
    }

    mutating func beginReturn() {
        guard !isReturning, selected == .now, available.contains(.recommended) else { return }
        selected = .recommended
        isReturning = true
    }

    mutating func landReturn() {
        guard isReturning else { return }
        marks = selected
        isReturning = false
    }

    mutating func reconcile(with choices: [SmartShiftChoice]) {
        available = choices.map(\.id)
        if !available.contains(selected) { selected = available.first ?? .now }
        marks = selected
        isReturning = false
    }
}
