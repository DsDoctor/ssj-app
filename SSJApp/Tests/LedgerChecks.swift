import Foundation

// Standalone Swift checks. Compile with Ledger.swift as described in iOS-README.md.
@main
struct LedgerChecks {
    @MainActor static func main() throws {
        checkAmountsAndDates()
        let id = UUID().uuidString
        let target = FileManager.default.temporaryDirectory.appending(path: id, directoryHint: .isDirectory)
        let defaults = UserDefaults(suiteName: id)!
        defer {
            try? FileManager.default.removeItem(at: target)
            defaults.removePersistentDomain(forName: id)
        }

        // A first launch has no seed transactions. Simulate an upgrade of this app's original store.
        let fresh = LedgerStore(directory: target, defaults: defaults)
        precondition(fresh.readError == nil && fresh.journal.entries.isEmpty)
        try checkLegacyVisibility(in: target, defaults: defaults)
        try checkCategoryRemoval(in: target, defaults: defaults)
        let old = """
        [{
          "id":"B48E4E71-78B2-46E4-88F5-1382DC56109B", "typeRaw":"expense", "amount":10.025,
          "primaryCategoryId":"expense.food", "primaryCategoryName":"餐饮",
          "secondaryCategoryId":"expense.food.正餐", "secondaryCategoryName":"正餐",
          "note":"测试", "date":780000000, "createdAt":780000000, "updatedAt":780000000
        }]
        """
        defaults.set(Data(old.utf8), forKey: "ssj.entries.v1")
        let db = LedgerStore(directory: target, defaults: defaults)
        precondition(db.readError == nil && db.journal.entries.count == 1)
        precondition(db.journal.entries[0].cents == 1003)
        precondition(db.journal.entries[0].note == "测试")
        precondition(db.journal.entries[0].subcategory == "expense.food.正餐")
        precondition(db.journal.categories == Category.defaults)
        try checkFlatUpgrade(db.journal, in: target, defaults: defaults)
        try checkChildren(in: target, defaults: defaults)
        try checkEditor(in: target, defaults: defaults)
        precondition(defaults.data(forKey: "ssj.entries.v1") == Data(old.utf8))

        let a = Transaction(book: .personal, flow: .expense, cents: 8,
                            category: "expense.food", day: 20261218, note: "同额")
        var b = a
        b.id = UUID()
        let c = Transaction(book: .business, flow: .income, cents: 37500,
                            category: "company.income.customer", day: 20261218, note: "营业款")
        try db.update(a)
        try db.update(b)
        try db.update(c)
        precondition(Totals(db.journal.entries(in: .personal, month: 202612)).balance == -16)
        precondition(Totals(db.journal.entries(in: .business, month: 202612)).income == 37500)
        var changed = a
        changed.day = 20261101
        try db.update(changed)
        try db.remove(b)
        precondition(db.journal.entries(in: .personal, month: 202612).isEmpty)
        precondition(Totals(db.journal.entries(in: .personal, month: 202611)).expense == 8)
        precondition(Totals(db.journal.entries(in: .personal, month: 202612, year: true)).expense == 8)
        changed.category = c.category
        do {
            try db.update(changed)
            fatalError("A transaction accepted a category from another book")
        } catch JournalError.invalid {}

        var food = db.journal.categories.first { $0.id == "expense.food" }!
        food.hidden = true
        food.name = "修改"
        try db.update(food)
        food.hidden = false
        precondition(db.journal.categories(in: .personal, for: .expense).contains(food))
        precondition(db.journal.entries(in: .personal, month: 202611).first?.category == food.id)
        do {
            try db.update(Category(id: "custom", book: .personal, flow: .expense, name: food.name, icon: "tag"))
            fatalError("A duplicate category was created")
        } catch JournalError.duplicate {}
        let business = db.journal.categories(in: .business, for: .income)
        for var category in business {
            category.hidden = true
            try db.update(category)
        }
        precondition(db.journal.categories(in: .business, for: .income) == business)

        let read = LedgerStore(directory: target, defaults: defaults)
        precondition(read.journal == db.journal)
        let file = target.appending(path: "journal-v3.json")
        let corrupt = Data("bad".utf8)
        try corrupt.write(to: file)
        let failed = LedgerStore(directory: target, defaults: defaults)
        precondition(failed.readError != nil)
        do {
            try failed.update(a)
            fatalError("An unreadable journal accepted a write")
        } catch JournalError.readOnly {}
        let result = try Data(contentsOf: file)
        precondition(result == corrupt)
        print("iOS 账本检查通过")
    }

    @MainActor
    private static func checkFlatUpgrade(_ original: Journal, in target: URL, defaults: UserDefaults) throws {
        let directory = target.appending(path: "flat", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        var flat = original
        flat.version = 2
        flat.categories.removeAll { $0.parentID != nil }
        flat.categories[0].name = "三餐"
        flat.categories[0].pinned = true
        let expectedRoots = flat.categories
        flat.categories[0].hidden = true
        flat.entries[0].subcategory = nil
        flat.entries[0].note = "正餐 · 测试"
        var unrelated = flat.entries[0]
        unrelated.id = UUID()
        flat.entries.append(unrelated)
        var data = try JSONEncoder().encode(flat)
        data.insert(contentsOf: #""companyEnabled":false,"#.utf8, at: 1)
        let file = directory.appending(path: "journal-v2.json")
        try data.write(to: file)
        let migrated = LedgerStore(directory: directory, defaults: defaults)
        precondition(migrated.readError == nil)
        precondition(migrated.journal.entries == [original.entries[0], unrelated])
        precondition(migrated.journal.categories.filter { $0.parentID == nil } == expectedRoots)
        let preserved = try Data(contentsOf: file)
        precondition(preserved == data)
        let repeated = LedgerStore(directory: directory, defaults: defaults)
        precondition(repeated.journal == migrated.journal)
        let standalone = try Journal.upgradeFlat(data, legacy: nil)
        precondition(standalone.entries == flat.entries)
        precondition(!standalone.categories.contains(where: \.hidden))
        flat.entries[0].note = "咖啡"
        let edited = try Journal.upgradeFlat(JSONEncoder().encode(flat), legacy: defaults.data(forKey: "ssj.entries.v1"))
        precondition(edited.entries == flat.entries)
    }

    @MainActor
    private static func checkChildren(in target: URL, defaults: UserDefaults) throws {
        let directory = target.appending(path: "two-level", directoryHint: .isDirectory)
        let db = LedgerStore(directory: directory, defaults: defaults)
        let catalog = db.journal.categoryIndex
        let food = catalog["expense.food"]!
        let car = catalog["expense.transport"]!
        let coffee = catalog["expense.food.咖啡"]!
        let expected = ["expense.transport.停车", "expense.transport.加油", "expense.shopping.日用品", "income.salary.基本工资"]
        precondition(expected.allSatisfy { catalog[$0]?.parentID != nil })
        precondition(db.journal.categories(in: .personal, for: .expense).count == 11)
        precondition(!db.journal.categories.contains { $0.book == .business && $0.parentID != nil })
        precondition(db.journal.suggestedName(in: .personal, for: .income) == "租金")
        precondition(db.journal.suggestedName(in: .personal, for: .expense, parent: car) == "高速费")
        for title in ["宠物", "美容", "通讯", "新分类1", "新分类2"] {
            precondition(db.journal.suggestedName(in: .personal, for: .expense) == title)
            var new = Category.custom(name: title, book: .personal, flow: .expense, parent: nil)
            if title == "宠物" { precondition(new.icon == "pawprint") }
            new.hidden = true
            try db.update(new)
            precondition(db.journal.categoryIndex[new.id]?.hidden == false)
        }
        for title in ["早餐", "夜宵"] {
            precondition(db.journal.suggestedName(in: .personal, for: .expense, parent: food) == title)
            let new = Category.custom(name: title, book: food.book, flow: food.flow, parent: food)
            precondition(new.parentID == food.id && new.icon == food.icon)
            try db.update(new)
        }
        let anotherBreakfast = Category.custom(name: "早餐", book: car.book, flow: car.flow, parent: car)
        try db.update(anotherBreakfast)
        do {
            try db.update(Category.custom(name: "早餐", book: food.book, flow: food.flow, parent: food))
            fatalError("A duplicate child was accepted")
        } catch JournalError.duplicate {}
        let drink = Transaction(book: .personal, flow: .expense, cents: 800, category: food.id,
                                subcategory: coffee.id, day: 20261218, note: "下午")
        let plain = Transaction(book: .personal, flow: .expense, cents: 300, category: food.id,
                                day: 20261218, note: "咖啡")
        let salary = Transaction(book: .personal, flow: .income, cents: 2000, category: "income.salary",
                                 subcategory: "income.salary.基本工资", day: 20261218, note: "")
        for entry in [drink, plain, salary] { try db.update(entry) }
        var wrong = drink
        wrong.subcategory = "expense.transport.停车"
        do {
            try db.update(wrong)
            fatalError("A transaction accepted a child of another parent")
        } catch JournalError.invalid {}
        var renamed = coffee
        renamed.name = "咖啡馆"
        renamed.hidden = true
        try db.update(renamed)
        renamed.hidden = false
        precondition(db.journal.categories(in: .personal, for: .expense, parent: food.id).contains(renamed))
        let entries = db.journal.entries(in: .personal, month: 202612)
        let primary = db.journal.ranking(entries, flow: .expense)
        let children = db.journal.ranking(entries, flow: .expense, parent: food.id)
        precondition(primary.count == 1 && primary[0].total == 1100)
        precondition(children.map(\.name) == ["咖啡馆", "未细分"])
        precondition(children.map(\.total) == [800, 300])
        precondition(db.journal.ranking(entries, flow: .income, parent: "income.salary").first?.total == 2000)
        let filter = LedgerFilter(keyword: "咖啡馆", category: food.id, subcategory: .exact(coffee.id))
        precondition(entries.filter { filter.matches($0, categories: db.journal.categoryIndex) } == [drink])
        let unspecified = LedgerFilter(category: food.id, subcategory: .exact(nil))
        precondition(entries.filter { unspecified.matches($0, categories: db.journal.categoryIndex) } == [plain])
        let reloaded = LedgerStore(directory: directory, defaults: defaults)
        precondition(reloaded.journal == db.journal)
    }

    @MainActor
    private static func checkEditor(in target: URL, defaults: UserDefaults) throws {
        let directory = target.appending(path: "editor", directoryHint: .isDirectory)
        let db = LedgerStore(directory: directory, defaults: defaults)
        var draft = EntryDraft()
        let first = draft.selection(in: db.journal, book: .personal)!
        precondition(first.title == "餐饮 · 正餐")
        precondition(db.journal.matchingChoices(for: .expense, query: "咖啡").first?.title == "餐饮 · 咖啡")
        precondition(db.journal.matchingChoices(for: .income, query: "咖啡").isEmpty)
        var pinned = db.journal.categoryIndex["expense.food.咖啡"]!
        pinned.pinned = true
        try db.update(pinned)
        precondition(draft.selection(in: db.journal, book: .personal)?.secondary == pinned)
        draft.note = "午餐"
        draft.date = JournalDate.date(20261219)
        draft.amount = "15.50"
        draft.choose(first)
        let a = try draft.save(to: db, book: .personal, original: nil, continueAdding: true)
        precondition(draft.note.isEmpty && draft.amount.isEmpty && draft.flow == .expense)
        precondition(JournalDate.key(draft.date) == 20261219 && draft.secondaryID == first.secondary?.id)
        precondition(a.note == "午餐" && a.cents == 1550 && a.subcategory == "expense.food.正餐")
        do {
            _ = try draft.save(to: db, book: .personal, original: nil, continueAdding: true)
            fatalError("Saving again without an amount must fail")
        } catch JournalError.invalid {}
        draft.amount = "15.50"
        let b = try draft.save(to: db, book: .personal, original: nil, continueAdding: true)
        precondition(a.id != b.id && a.day == b.day && b.note.isEmpty)
        let recent = db.journal.recentChoices(for: .expense)
        precondition(recent.first?.title == first.title && recent.filter { $0.id == first.id }.count == 1)
        draft.flow = .income
        draft.amount = "8000"
        let salary = try draft.save(to: db, book: .personal, original: nil, continueAdding: true)
        precondition(draft.flow == .income && salary.subcategory == "income.salary.基本工资")
        precondition(db.journal.recentChoices(for: .income).count == 1)
        draft.flow = .expense
        draft.choose(CategoryChoice(primary: first.primary, secondary: nil))
        draft.amount = "2"
        let unspecified = try draft.save(to: db, book: .personal, original: nil, continueAdding: false)
        let old = EntryDraft(original: unspecified)
        precondition(old.selection(in: db.journal, book: .personal)?.title == "餐饮 · 未细分")
        do {
            _ = try draft.save(to: db, book: .personal, original: a, continueAdding: true)
            fatalError("Continuing while editing overwrote an existing entry")
        } catch JournalError.invalid {}
        var legacy = first.secondary!
        legacy.hidden = true
        try db.update(legacy)
        precondition(db.journal.recentChoices(for: .expense).contains(first))
        precondition(db.journal.matchingChoices(for: .expense, query: legacy.name).contains(first))
        precondition(EntryDraft(original: a).selection(in: db.journal, book: .personal) == first)
        let custom = try db.saveCategory(" 早餐 ", book: .personal, flow: .expense, parent: first.primary)
        precondition(custom.name == "早餐" && custom.icon == first.primary.icon)
        do {
            _ = try db.saveCategory("未细分", book: .personal, flow: .expense, parent: first.primary)
            fatalError("The reserved name was accepted")
        } catch JournalError.reservedName {}
    }

    @MainActor
    private static func checkLegacyVisibility(in target: URL, defaults: UserDefaults) throws {
        let fresh = Journal()
        precondition(fresh.categories == Category.defaults && !fresh.categories.contains(where: \.hidden))
        precondition(fresh.categories(in: .personal, for: .expense).count == 11)
        precondition(fresh.categories(in: .personal, for: .income).count == 6)
        for book in Book.allCases {
            for flow in Flow.allCases {
                let roots = fresh.categories(in: book, for: flow)
                let children = roots.flatMap { fresh.categories(in: book, for: flow, parent: $0.id) }
                let expected = Category.defaults.filter { $0.book == book && $0.flow == flow }
                precondition(Set((roots + children).map(\.id)) == Set(expected.map(\.id)))
            }
        }

        let directory = target.appending(path: "legacy-visibility", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let file = directory.appending(path: "journal-v3.json")
        var previous = Journal()
        previous.categories.removeAll {
            $0.id == "expense.subscription" || $0.parentID == "expense.subscription" || $0.id == "expense.food.食品购物"
        }
        let custom = Category.custom(name: "健身", book: .personal, flow: .expense, parent: nil)
        let customChild = Category.custom(name: "私教", book: .personal, flow: .expense, parent: custom)
        previous.categories += [custom, customChild]
        for i in previous.categories.indices {
            switch previous.categories[i].id {
            case "expense.gift.礼物": previous.categories[i].name = "节日礼物"
            case "income.invest.利息": previous.categories[i].pinned = true
            case custom.id, customChild.id, "expense.food.咖啡", "expense.home", "company.expense.office":
                previous.categories[i].hidden = true
            default: break
            }
        }
        previous.entries = [
            Transaction(book: .personal, flow: .expense, cents: 230, category: custom.id,
                        subcategory: customChild.id, day: 20260412, note: "用过"),
            Transaction(book: .personal, flow: .expense, cents: 870, category: "expense.food",
                        subcategory: "expense.food.咖啡", day: 20260924, note: "已隐藏"),
            Transaction(book: .business, flow: .expense, cents: 500, category: "company.expense.office",
                        day: 20260924, note: "旧公司账")
        ]
        // These legacy settings are ignored and omitted on the next save.
        var data = try JSONEncoder().encode(previous)
        data.insert(contentsOf: #""companyEnabled":true,"compacted":true,"#.utf8, at: 1)
        try data.write(to: file)
        var expected = previous
        for i in expected.categories.indices { expected.categories[i].hidden = false }
        let db = LedgerStore(directory: directory, defaults: defaults)
        precondition(db.readError == nil && db.journal == expected)
        precondition(db.journal.matchingChoices(for: .expense, query: "私教").first?.id == customChild.id)
        precondition(Set(db.journal.recentChoices(for: .expense).map(\.id)) == [customChild.id, "expense.food.咖啡"])
        precondition(db.journal.categories(in: .business, for: .expense).contains { $0.id == "company.expense.office" })
        let savedData = try Data(contentsOf: file)
        let saved = try JSONDecoder().decode(Journal.self, from: savedData)
        precondition(saved == expected)
        let fields = try JSONSerialization.jsonObject(with: savedData) as! [String: Any]
        precondition(fields["companyEnabled"] == nil)
        let reopened = LedgerStore(directory: directory, defaults: defaults)
        precondition(reopened.readError == nil && reopened.journal == expected)

        let destination = CategoryChoice(primary: expected.categoryIndex["expense.food"]!, secondary: nil)
        let removal = try reopened.journal.removalPlan(for: custom)
        try reopened.removeCategory(removal, movingTo: destination)
        let afterDeletion = LedgerStore(directory: directory, defaults: defaults)
        precondition(afterDeletion.readError == nil && afterDeletion.journal == reopened.journal)
        for id in [custom.id, customChild.id, "expense.subscription", "expense.food.食品购物"] {
            precondition(afterDeletion.journal.categoryIndex[id] == nil)
        }
    }

    @MainActor
    private static func checkCategoryRemoval(in target: URL, defaults: UserDefaults) throws {
        let directory = target.appending(path: "remove", directoryHint: .isDirectory)
        let db = LedgerStore(directory: directory, defaults: defaults)
        let index = db.journal.categoryIndex
        let food = index["expense.food"]!, car = index["expense.transport"]!
        let coffee = index["expense.food.咖啡"]!, meal = index["expense.food.正餐"]!
        let drink = Transaction(book: .personal, flow: .expense, cents: 1234, category: food.id,
                                subcategory: coffee.id, day: 20250101, note: "保留这段备注")
        let plain = Transaction(book: .personal, flow: .expense, cents: 567, category: food.id,
                                day: 20260510, note: "未细分")
        let otherBook = Transaction(book: .business, flow: .expense, cents: 800, category: "company.expense.office",
                                    day: 20261110, note: "办公")
        for entry in [drink, plain, otherBook] { try db.update(entry) }

        // Every rejected transfer must leave both the catalog and all entries untouched.
        func reject(_ plan: CategoryRemoval, _ destination: CategoryChoice?) throws {
            let before = db.journal
            let change = db.lastCategoryChange
            do {
                try db.removeCategory(plan, movingTo: destination)
                fatalError("An invalid category transfer succeeded")
            } catch is JournalError {}
            precondition(db.journal == before && db.lastCategoryChange == change)
        }

        var draft = EntryDraft(original: drink)
        draft.amount = "45.67"
        draft.note = "尚未保存"
        draft.date = JournalDate.date(20260123)
        var unrelated = EntryDraft(original: otherBook)
        var filter = LedgerFilter(keyword: "保留", flow: .expense, category: food.id, subcategory: .exact(coffee.id))
        let child = try db.journal.removalPlan(for: coffee)
        precondition(child.source == coffee && child.descendants.isEmpty && child.entryIDs == [drink.id])
        precondition(child.destinations.allSatisfy { $0.primary == food && $0.secondary != coffee && $0.secondary?.hidden != true })
        try reject(child, nil)
        try reject(child, CategoryChoice(primary: food, secondary: coffee))
        precondition(child.destinations.contains { $0.secondary?.id == "expense.food.食品购物" })
        try reject(child, CategoryChoice(primary: food, secondary: index["expense.transport.停车"]!))
        try reject(child, CategoryChoice(primary: car, secondary: index["expense.transport.停车"]!))
        try db.removeCategory(child, movingTo: child.destinations.first { $0.secondary == meal }!)
        var moved = drink
        moved.subcategory = meal.id
        precondition(db.journal.entries == [moved, plain, otherBook])
        precondition(db.journal.categoryIndex[coffee.id] == nil)
        draft.redirect(db.lastCategoryChange!)
        unrelated.redirect(db.lastCategoryChange!)
        filter.clearDeletedCategories(in: db.journal)
        precondition(draft.primaryID == food.id && draft.secondaryID == meal.id)
        precondition(unrelated.primaryID == otherBook.category && unrelated.secondaryID == nil)
        precondition(filter == LedgerFilter(keyword: "保留", flow: .expense, category: food.id))

        let toParent = try db.journal.removalPlan(for: meal)
        try db.removeCategory(toParent, movingTo: toParent.destinations.first { $0.secondary == nil }!)
        moved.subcategory = nil
        precondition(db.journal.entries == [moved, plain, otherBook])
        draft.redirect(db.lastCategoryChange!)
        precondition(draft.primaryID == food.id && draft.secondaryID == nil)
        let stale = try db.journal.removalPlan(for: food)
        let added = Transaction(book: .personal, flow: .expense, cents: 80, category: food.id,
                                subcategory: "expense.food.外卖", day: 20261207, note: "确认前新增")
        try db.update(added)
        let toCar = CategoryChoice(primary: car, secondary: nil)
        try reject(stale, toCar)

        let root = try db.journal.removalPlan(for: food)
        let children = db.journal.categories.filter { $0.parentID == food.id }
        precondition(Set(root.descendants.map(\.id)) == Set(children.map(\.id)))
        precondition(root.entryIDs == [drink.id, plain.id, added.id])
        precondition(root.destinations.allSatisfy {
            $0.primary.book == .personal && $0.primary.flow == .expense && $0.primary.parentID == nil &&
                !$0.primary.hidden && $0.primary != food && $0.secondary == nil
        })
        try reject(root, nil)
        precondition(root.destinations.contains { $0.primary.id == "expense.study" })
        for id in [food.id, "expense.food.外卖", "income.salary", "company.expense.office"] {
            try reject(root, CategoryChoice(primary: index[id]!, secondary: nil))
        }
        try reject(root, CategoryChoice(primary: car, secondary: index["expense.transport.停车"]!))
        let expected = db.journal.entries.map { entry in
            var copy = entry
            if entry.category == food.id {
                copy.category = car.id
                copy.subcategory = nil
            }
            return copy
        }
        filter.subcategory = .exact(added.subcategory)
        var nested = EntryDraft(original: added)
        try db.removeCategory(root, movingTo: toCar)
        filter.clearDeletedCategories(in: db.journal)
        draft.redirect(db.lastCategoryChange!)
        nested.redirect(db.lastCategoryChange!)
        precondition(filter == LedgerFilter(keyword: "保留", flow: .expense))
        precondition(draft.primaryID == car.id && draft.secondaryID == nil)
        precondition(draft.amount == "45.67" && draft.note == "尚未保存" && draft.flow == .expense)
        precondition(JournalDate.key(draft.date) == 20260123)
        precondition(nested.primaryID == car.id && nested.secondaryID == nil)
        precondition(nested.selection(in: db.journal, book: .personal) == toCar)
        precondition(db.journal.entries == expected)
        precondition(!db.journal.categories.contains { $0.id == food.id || $0.parentID == food.id })
        precondition(db.journal.recentChoices(for: .expense).map(\.id) == [car.id])

        let empty = try db.journal.removalPlan(for: index["expense.shopping"]!)
        precondition(empty.entryIDs.isEmpty && !empty.descendants.isEmpty)
        try db.removeCategory(empty, movingTo: nil)
        precondition(db.journal.categoryIndex[empty.source.id] == nil)
        let business = db.journal.categories(in: .business, for: .income)
        try db.removeCategory(db.journal.removalPlan(for: business[0]), movingTo: nil)
        do {
            let last = try db.journal.removalPlan(for: business[1])
            try db.removeCategory(last, movingTo: nil)
            fatalError("The last primary was removed")
        } catch JournalError.noCategory {}
        let reopened = LedgerStore(directory: directory, defaults: defaults)
        precondition(reopened.readError == nil && reopened.journal == db.journal)
        precondition(reopened.journal.entries == expected)
    }

    private static func checkAmountsAndDates() {
        precondition(Money.parse("0.01") == 1 && Money.parse("32.50") == 3250 && Money.parse("1,25") == 125)
        precondition(Money.parse("99999999999.99") == 9_999_999_999_999)
        for bad in ["0", "-0.01", "nan", "1e9", "", "0.001", "1..0", ".", "1,000.00", "100000000000"] {
            precondition(Money.parse(bad) == nil)
        }
        precondition(Money.text(-1234567) == "−¥12,345.67")
        precondition(Money.text(123, signed: true, concealed: true) == "¥••••")
        precondition(JournalDate.move(202612, by: 1) == 202701 && JournalDate.move(202601, by: -1) == 202512)
        precondition(JournalDate.isValid(20000229) && !JournalDate.isValid(19000229))
        precondition(!JournalDate.isValid(20261301) && !JournalDate.isValid(20261131))
    }
}
