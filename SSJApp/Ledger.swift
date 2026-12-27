import Foundation
import Observation

enum Book: String, CaseIterable, Codable, Identifiable {
    case personal = "个人账", business = "公司账"
    var id: Self { self }
}

enum Flow: String, CaseIterable, Codable, Identifiable {
    case expense, income
    var title: String { self == .expense ? "支出" : "收入" }
    var id: Self { self }
}

struct Category: Identifiable, Codable, Equatable {
    let id: String
    let book: Book
    let flow: Flow
    var name: String
    let icon: String
    var pinned = false
    // Retained only for decoding and upgrading the previous on-disk format.
    var hidden = false
    var parentID: String?

    static let unspecified = "未细分"
    private static let childNames: [String: [String]] = [
        "expense.food": ["正餐", "咖啡", "甜点饮料", "食品购物", "外卖", "聚餐"],
        "expense.transport": ["公共交通", "打车", "加油", "停车", "火车机票"],
        "expense.shopping": ["日用品", "服饰鞋包", "数码电器", "家居用品", "其他购物"],
        "expense.charge": ["家充", "公共充电", "充电服务费"],
        "expense.home": ["房租", "房贷", "物业", "水电燃气", "维修"],
        "expense.fun": ["电影演出", "游戏", "旅行", "运动健身", "订阅会员"],
        "expense.subscription": ["音乐", "视频", "软件", "其他订阅"],
        "expense.study": ["书籍", "课程", "考试", "文具", "知识付费"],
        "expense.health": ["药品", "门诊", "体检", "保险", "护理"],
        "expense.gift": ["礼物", "红包", "请客", "家庭支出", "捐赠"],
        "expense.other": ["手续费", "罚款", "未知支出", "其他"],
        "income.salary": ["基本工资", "绩效奖金", "补贴", "加班费"],
        "income.bonus": ["年终奖", "项目奖金", "节日奖金", "其他奖金"],
        "income.side": ["咨询", "兼职", "内容收入", "服务收入"],
        "income.invest": ["股票基金", "利息", "分红", "理财收益"],
        "income.reimburse": ["公司报销", "差旅报销", "医保报销", "退款"],
        "income.other": ["红包", "礼金", "二手出售", "其他收入"]
    ]

    var defaultChildren: [Category] {
        guard book == .personal && parentID == nil else { return [] }
        return (Self.childNames[id] ?? []).map { title in
            Category(id: id + "." + title, book: book, flow: flow, name: title,
                     icon: icon, parentID: id)
        }
    }

    static func custom(name: String, book: Book, flow: Flow, parent: Category?) -> Category {
        let symbols = ["宠物": "pawprint", "美容": "scissors", "通讯": "phone", "租金": "house",
                       "返现": "banknote", "利息": "chart.line.uptrend.xyaxis", "税费": "doc.text",
                       "房租": "house", "保险": "shield", "维修": "wrench", "服务费": "briefcase"]
        let icon = parent?.icon ?? symbols[name] ?? (flow == .income ? "plus.circle" : "tag")
        return Category(id: UUID().uuidString, book: book, flow: flow, name: name,
                        icon: icon, parentID: parent?.id)
    }

    static let defaults: [Category] = {
        var result = [Category]()
        func group(_ book: Book, _ flow: Flow, _ items: [(String, String, String)]) {
            for (key, name, icon) in items {
                let prefix = book == .business ? "company." : ""
                result.append(Category(id: prefix + flow.rawValue + "." + key, book: book, flow: flow, name: name, icon: icon))
            }
        }
        group(.personal, .expense, [
            ("food","餐饮","fork.knife"), ("transport","交通","car"), ("shopping","购物","cart"),
            ("charge","充电","bolt"), ("home","住房","house"), ("fun","娱乐","ticket"),
            ("subscription","订阅","calendar"), ("study","学习","book"), ("health","医疗","cross.case"),
            ("gift","人情","gift"), ("other","其他","ellipsis.circle")
        ])
        group(.personal, .income, [
            ("salary","工资","banknote"), ("bonus","奖金","star"), ("side","副业","briefcase"),
            ("invest","投资","chart.line.uptrend.xyaxis"), ("reimburse","报销","doc.text"), ("other","其他","plus.circle")
        ])
        group(.business, .income, [("customer","客户收款","briefcase"), ("other","其他","plus.circle")])
        group(.business, .expense, [
            ("purchase","采购","cart"), ("office","办公","desktopcomputer"), ("travel","差旅","airplane"),
            ("other","其他","ellipsis.circle")
        ])
        return result + result.flatMap(\.defaultChildren)
    }()
}

enum Money {
    static func parse(_ text: String) -> Int64? {
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: ",", with: ".")
        let parts = value.split(separator: ".", omittingEmptySubsequences: false)
        guard (1...2).contains(parts.count), !parts[0].isEmpty, parts[0].count <= 11,
              parts.allSatisfy({ $0.allSatisfy { $0.isASCII && $0.isNumber } }),
              let whole = Int64(parts[0]) else { return nil }
        let fraction = parts.count == 2 ? String(parts[1]) : ""
        guard fraction.count <= 2 else { return nil }
        let amount = whole * 100 + (Int64((fraction + "00").prefix(2)) ?? 0)
        return amount > 0 ? amount : nil
    }

    static func text(_ amount: Int64, signed: Bool = false, concealed: Bool = false) -> String {
        if concealed { return "¥••••" }
        let prefix = amount < 0 ? "−" : (signed ? "+" : "")
        let magnitude = amount.magnitude
        let units = (magnitude / 100).formatted(.number.locale(Locale(identifier: "zh_CN")))
        return prefix + "¥" + units + String(format: ".%02d", Int(magnitude % 100))
    }

    static func editable(_ amount: Int64) -> String {
        String(amount / 100) + String(format: ".%02d", Int(amount % 100))
    }
}

// A transaction's calendar day must not move if the device changes time zones.
enum JournalDate {
    static var calendar: Calendar { Calendar(identifier: .gregorian) }
    static func key(_ date: Date) -> Int {
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return (parts.year ?? 0) * 10_000 + (parts.month ?? 0) * 100 + (parts.day ?? 0)
    }

    static func date(_ key: Int) -> Date {
        calendar.date(from: DateComponents(year: key / 10_000, month: key / 100 % 100, day: key % 100, hour: 12)) ?? Date()
    }

    static func isValid(_ key: Int) -> Bool {
        // Validate the stored calendar day without normalizing invalid dates into the next month.
        guard (10101...99991231).contains(key) else { return false }
        let year = key / 10_000, month = key / 100 % 100
        guard (1...12).contains(month) else { return false }
        let leap = year.isMultiple(of: 4) && (!year.isMultiple(of: 100) || year.isMultiple(of: 400))
        let days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
        return (1...days[month - 1]).contains(key % 100)
    }

    static func move(_ month: Int, by step: Int) -> Int {
        key(calendar.date(byAdding: .month, value: step, to: date(month * 100 + 1)) ?? Date()) / 100
    }

    static func title(_ month: Int) -> String {
        month / 100 == key(Date()) / 10_000 ? "\(month % 100)月" : "\(month / 100)年\(month % 100)月"
    }
}

struct Transaction: Identifiable, Codable, Equatable {
    var id = UUID()
    let book: Book
    var flow: Flow
    var cents: Int64
    var category: String
    var subcategory: String?
    var day: Int
    var note: String
    var createdAt = Date()
    var updatedAt = Date()
    var signed: Int64 { flow == .expense ? -cents : cents }
}

struct Totals {
    var income: Int64 = 0
    var expense: Int64 = 0
    var balance: Int64 { income - expense }

    init(_ entries: [Transaction]) {
        for item in entries {
            if item.flow == .expense { expense += item.cents }
            else { income += item.cents }
        }
    }
}

enum SubcategoryFilter: Equatable {
    case any
    case exact(String?)

    func matches(_ key: String?) -> Bool {
        switch self {
        case .any: true
        case .exact(let expected): key == expected
        }
    }
}

struct LedgerFilter: Equatable {
    var keyword = ""
    var flow: Flow?
    var category: String?
    var subcategory = SubcategoryFilter.any

    mutating func clearDeletedCategories(in journal: Journal) {
        let index = journal.categoryIndex
        if let category, index[category] == nil {
            self.category = nil
            subcategory = .any
        } else if case .exact(let id?) = subcategory, index[id]?.parentID != category {
            subcategory = .any
        }
    }

    func matches(_ entry: Transaction, categories: [String: Category]) -> Bool {
        guard flow == nil || entry.flow == flow,
              category == nil || entry.category == category,
              subcategory.matches(entry.subcategory) else { return false }
        let query = keyword.trimmingCharacters(in: .whitespacesAndNewlines)
        let primary = categories[entry.category]?.name ?? ""
        let secondary = entry.subcategory.flatMap { categories[$0]?.name }
            ?? (entry.book == .personal ? Category.unspecified : "")
        return query.isEmpty || [entry.note, primary, secondary].contains { $0.localizedCaseInsensitiveContains(query) }
    }
}

struct CategoryTotal: Identifiable {
    let category: Category?
    let total: Int64
    var id: String? { category?.id }
    var name: String { category?.name ?? Category.unspecified }
}

struct CategoryChoice: Identifiable, Equatable {
    let primary: Category
    let secondary: Category?
    var id: String { secondary?.id ?? primary.id }
    var title: String { primary.name + " · " + (secondary?.name ?? Category.unspecified) }
    var icon: String { primary.icon }
}

struct EntryDraft {
    var amount: String
    var flow: Flow
    var primaryID: String?
    var secondaryID: String?
    var date: Date
    var note: String

    init(original: Transaction? = nil) {
        amount = original.map { Money.editable($0.cents) } ?? ""
        flow = original?.flow ?? .expense
        primaryID = original?.category
        secondaryID = original?.subcategory
        date = original.map { JournalDate.date($0.day) } ?? Date()
        note = original?.note ?? ""
    }

    mutating func choose(_ choice: CategoryChoice) {
        primaryID = choice.primary.id
        secondaryID = choice.secondary?.id
    }

    mutating func redirect(_ change: CategoryChange) {
        if let parent = change.source.parentID {
            guard secondaryID == change.source.id else { return }
            primaryID = parent
        } else {
            guard primaryID == change.source.id else { return }
            primaryID = change.destination?.primary.id
        }
        secondaryID = change.destination?.secondary?.id
    }

    func selection(in journal: Journal, book: Book) -> CategoryChoice? {
        let parents = journal.categories(in: book, for: flow)
        guard let primary = parents.first(where: { $0.id == primaryID }) ?? parents.first else { return nil }
        guard book == .personal else { return CategoryChoice(primary: primary, secondary: nil) }
        let children = journal.categories(in: book, for: flow, parent: primary.id)
        // An explicitly selected primary without a child is a deliberate “未细分” entry.
        let secondary = primary.id == primaryID ? children.first { $0.id == secondaryID } : children.first
        return CategoryChoice(primary: primary, secondary: secondary)
    }

    @MainActor
    mutating func save(to store: LedgerStore, book: Book, original: Transaction?, continueAdding: Bool) throws -> Transaction {
        guard !continueAdding || (original == nil && book == .personal),
              let choice = selection(in: store.journal, book: book),
              let cents = Money.parse(amount) else { throw JournalError.invalid }
        let now = Date()
        let entry = Transaction(id: original?.id ?? UUID(), book: book, flow: flow, cents: cents,
            category: choice.primary.id, subcategory: choice.secondary?.id, day: JournalDate.key(date),
            note: note.trimmingCharacters(in: .whitespacesAndNewlines), createdAt: original?.createdAt ?? now, updatedAt: now)
        try store.update(entry)
        if continueAdding {
            choose(choice)
            amount = ""
            note = ""
        }
        return entry
    }
}

struct CategoryRemoval: Equatable, Identifiable {
    let source: Category
    let descendants: [Category]
    let entries: [Transaction]
    let destinations: [CategoryChoice]
    var id: String { source.id }
    var entryIDs: Set<UUID> { Set(entries.map(\.id)) }
}

struct CategoryChange: Equatable {
    let source: Category
    let destination: CategoryChoice?
}

struct Journal: Codable, Equatable {
    var version = 3
    var entries: [Transaction] = []
    var categories = Category.defaults

    // Existing category IDs are authoritative. In particular, do not re-seed deleted defaults.
    mutating func revealLegacyCategories() {
        for i in categories.indices where categories[i].hidden { categories[i].hidden = false }
    }

    func removalPlan(for category: Category) throws -> CategoryRemoval {
        guard categoryIndex[category.id] == category else { throw JournalError.categoryChanged }
        let siblings = categories(in: category.book, for: category.flow, parent: category.parentID)
            .filter { $0.id != category.id }
        if let parentID = category.parentID {
            guard let parent = categoryIndex[parentID] else { throw JournalError.invalid }
            let options = siblings.map { CategoryChoice(primary: parent, secondary: $0) }
                + [CategoryChoice(primary: parent, secondary: nil)]
            return CategoryRemoval(source: category, descendants: [],
                entries: entries.filter { $0.subcategory == category.id }, destinations: options)
        }
        guard !siblings.isEmpty else { throw JournalError.noCategory }
        return CategoryRemoval(source: category, descendants: categories.filter { $0.parentID == category.id },
            entries: entries.filter { $0.category == category.id },
            destinations: siblings.map { CategoryChoice(primary: $0, secondary: nil) })
    }

    var categoryIndex: [String: Category] {
        Dictionary(uniqueKeysWithValues: categories.map { ($0.id, $0) })
    }

    func categories(in book: Book, for flow: Flow, parent: String? = nil) -> [Category] {
        categories.filter { $0.book == book && $0.flow == flow && $0.parentID == parent }
            .sorted { $0.pinned && !$1.pinned }
    }

    func recentChoices(for flow: Flow) -> [CategoryChoice] {
        let index = categoryIndex
        let recent = entries.filter { $0.book == .personal && $0.flow == flow }.sorted { $0.updatedAt > $1.updatedAt }
        var choices: [CategoryChoice] = []
        var seen = Set<String>()
        for entry in recent {
            guard let primary = index[entry.category] else { continue }
            let child = entry.subcategory.flatMap { index[$0] }
            let choice = CategoryChoice(primary: primary, secondary: child)
            if seen.insert(choice.id).inserted {
                choices.append(choice)
                if choices.count == 6 { break }
            }
        }
        return choices
    }

    func matchingChoices(for flow: Flow, query: String) -> [CategoryChoice] {
        let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
        var matches: [CategoryChoice] = []
        for primary in categories(in: .personal, for: flow) {
            let children = categories(in: .personal, for: flow, parent: primary.id)
            let choices = children.map { CategoryChoice(primary: primary, secondary: $0) }
                + [CategoryChoice(primary: primary, secondary: nil)]
            matches += choices.filter { $0.title.localizedCaseInsensitiveContains(text) }
        }
        return matches
    }

    func suggestedName(in book: Book, for flow: Flow, parent: Category? = nil) -> String {
        let candidates: [String]
        if let parent {
            let suggestions = [
                "餐饮": ["早餐", "夜宵", "午餐", "晚餐"], "交通": ["高速费", "洗车", "保养"],
                "购物": ["美妆", "宠物用品"], "充电": ["停车充电", "换电"],
                "住房": ["家政", "家具"], "娱乐": ["演唱会", "健身房"], "订阅": ["云存储", "电子书"],
                "学习": ["资料", "培训"], "医疗": ["牙科", "住院"], "人情": ["婚礼", "生日"],
                "工资": ["津贴", "提成"], "奖金": ["季度奖", "全勤奖"], "副业": ["设计", "家教"],
                "投资": ["债券", "黄金"], "报销": ["交通报销", "餐费报销"], "宠物": ["宠物食品", "宠物医疗"]
            ]
            candidates = suggestions[parent.name] ?? []
        } else if book == .personal {
            candidates = flow == .expense ? ["宠物", "美容", "通讯"] : ["租金", "返现", "利息"]
        } else {
            candidates = flow == .expense ? ["税费", "房租", "保险"] : ["服务费", "租金", "利息"]
        }
        let used = Set(categories(in: book, for: flow, parent: parent?.id).map(\.name))
        if let name = candidates.first(where: { !used.contains($0) }) { return name }
        var suffix = 1
        while used.contains("新分类\(suffix)") { suffix += 1 }
        return "新分类\(suffix)"
    }

    func entries(in book: Book, month: Int, year: Bool = false) -> [Transaction] {
        entries.filter { $0.book == book && (year ? $0.day / 10_000 == month / 100 : $0.day / 100 == month) }
            .sorted { $0.day == $1.day ? $0.createdAt > $1.createdAt : $0.day > $1.day }
    }

    func ranking(_ entries: [Transaction], flow: Flow, parent: String? = nil) -> [CategoryTotal] {
        let index = categoryIndex
        var totals = [String?: Int64]()
        for entry in entries where entry.flow == flow && (parent == nil || entry.category == parent) {
            let key = parent == nil ? entry.category : entry.subcategory
            totals[key, default: 0] += entry.cents
        }
        return totals.map { key, total in
            CategoryTotal(category: key.flatMap { index[$0] }, total: total)
        }.sorted { $0.total == $1.total ? $0.name < $1.name : $0.total > $1.total }
    }

    func validate() throws {
        guard version == 3, Set(entries.map(\.id)).count == entries.count,
              Set(categories.map(\.id)).count == categories.count else { throw JournalError.invalid }
        let index = categoryIndex
        for category in categories {
            guard !category.id.isEmpty, !category.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            else { throw JournalError.invalid }
            if let parentID = category.parentID {
                guard category.book == .personal, category.name != Category.unspecified,
                      let parent = index[parentID], parent.parentID == nil,
                      parent.flow == category.flow, parent.book == category.book else { throw JournalError.invalid }
            }
        }
        var sum: Int64 = 0
        for entry in entries {
            guard entry.cents > 0, entry.cents < 10_000_000_000_000,
                  JournalDate.isValid(entry.day),
                  let category = index[entry.category], category.parentID == nil,
                  category.book == entry.book, category.flow == entry.flow,
                  entry.cents <= Int64.max - sum else { throw JournalError.invalid }
            if let key = entry.subcategory {
                guard index[key]?.parentID == entry.category else { throw JournalError.invalid }
            }
            sum += entry.cents
        }
        for book in Book.allCases {
            for flow in Flow.allCases where categories(in: book, for: flow).isEmpty {
                throw JournalError.noCategory
            }
        }
    }

    static func migrate(_ data: Data) throws -> Journal {
        struct Old: Decodable {
            let id: UUID
            let typeRaw: Flow
            let amount: Decimal
            let primaryCategoryId, primaryCategoryName, secondaryCategoryId, secondaryCategoryName, note: String
            let date, createdAt, updatedAt: Date
        }
        var journal = Journal()
        for old in try JSONDecoder().decode([Old].self, from: data) {
            var amount = old.amount * 100
            var rounded = Decimal()
            NSDecimalRound(&rounded, &amount, 0, .plain)
            guard rounded > 0, rounded < 10_000_000_000_000 else { throw JournalError.invalid }
            if !journal.categories.contains(where: { $0.id == old.primaryCategoryId }) {
                journal.categories.append(Category(id: old.primaryCategoryId, book: .personal, flow: old.typeRaw,
                                                   name: old.primaryCategoryName, icon: "tag"))
            }
            let childID = old.secondaryCategoryId.isEmpty ? nil : old.secondaryCategoryId
            if let childID, !journal.categories.contains(where: { $0.id == childID }) {
                journal.categories.append(Category(id: childID, book: .personal, flow: old.typeRaw,
                    name: old.secondaryCategoryName, icon: "tag", parentID: old.primaryCategoryId))
            }
            journal.entries.append(Transaction(id: old.id, book: .personal, flow: old.typeRaw,
                cents: NSDecimalNumber(decimal: rounded).int64Value, category: old.primaryCategoryId,
                subcategory: childID, day: JournalDate.key(old.date), note: old.note, createdAt: old.createdAt, updatedAt: old.updatedAt))
        }
        journal.revealLegacyCategories()
        try journal.validate()
        return journal
    }

    static func upgradeFlat(_ data: Data, legacy: Data?) throws -> Journal {
        var journal = try JSONDecoder().decode(Journal.self, from: data)
        guard journal.version == 2, journal.categories.allSatisfy({ $0.parentID == nil }),
              journal.entries.allSatisfy({ $0.subcategory == nil }) else { throw JournalError.invalid }
        journal.version = 3
        let existing = Set(journal.categories.map(\.id))
        journal.categories += journal.categories.flatMap(\.defaultChildren).filter { !existing.contains($0.id) }
        try journal.validate()

        // Reattach a v1 child only to an untouched v1 import with exactly the same ID and fields.
        // A standalone v2 note is always opaque, even if it is identical to a known child name.
        if let legacy, let original = try? migrate(legacy) {
            let previous = Dictionary(uniqueKeysWithValues: original.entries.map { ($0.id, $0) })
            let oldIndex = original.categoryIndex
            let index = journal.categoryIndex
            for (offset, entry) in journal.entries.enumerated() {
                guard var old = previous[entry.id], let child = old.subcategory,
                      let name = oldIndex[child]?.name, index[child]?.parentID == entry.category else { continue }
                let note = old.note
                old.subcategory = nil
                old.note = [name, note].filter { !$0.isEmpty }.joined(separator: " · ")
                guard old == entry else { continue }
                journal.entries[offset].subcategory = child
                journal.entries[offset].note = note
            }
        }
        journal.revealLegacyCategories()
        try journal.validate()
        return journal
    }
}

enum JournalError: LocalizedError {
    case invalid, noCategory, readOnly, duplicate, invalidName, reservedName, transferRequired, categoryChanged
    var errorDescription: String? {
        switch self {
        case .invalid: "账本数据校验失败，原文件已保留。"
        case .noCategory: "请至少保留一个可用的一级分类。"
        case .transferRequired: "请选择可用的转入分类。"
        case .categoryChanged: "分类或流水已更新，请重新选择。"
        case .readOnly: "暂时无法读取本机账本，已停止写入以保护原数据。请解锁设备后重新打开。"
        case .duplicate: "已有同名分类，请换个名称。"
        case .invalidName: "分类名称需要 1 到 12 个字。"
        case .reservedName: "「未细分」用于没有二级分类的流水，请换个名称。"
        }
    }
}

@MainActor @Observable
final class LedgerStore {
    private(set) var journal = Journal()
    private(set) var readError: String?
    private(set) var lastCategoryChange: CategoryChange?
    private let file: URL

    init(directory: URL = URL.applicationSupportDirectory.appending(path: "Ledger", directoryHint: .isDirectory),
         defaults: UserDefaults = .standard) {
        file = directory.appending(path: "journal-v3.json")
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            var url = directory
            var flags = URLResourceValues()
            flags.isExcludedFromBackup = true
            try url.setResourceValues(flags)
            if let savedData = try Self.readIfPresent(file) {
                var saved = try JSONDecoder().decode(Journal.self, from: savedData)
                try saved.validate()
                if saved.categories.contains(where: \.hidden) {
                    saved.revealLegacyCategories()
                    try save(saved)
                } else {
                    journal = saved
                }
            } else {
                // Only the absence of a new journal allows migration. Failed reads must never reset it.
                let legacy = defaults.object(forKey: "ssj.entries.v1")
                let flat = directory.appending(path: "journal-v2.json")
                if let data = try Self.readIfPresent(flat) {
                    try save(Journal.upgradeFlat(data, legacy: legacy as? Data))
                } else if let legacy {
                    guard let original = legacy as? Data else { throw JournalError.invalid }
                    try save(Journal.migrate(original))
                }
            }
        } catch {
            readError = JournalError.readOnly.localizedDescription
        }
    }

    private static func readIfPresent(_ url: URL) throws -> Data? {
        do { return try Data(contentsOf: url) }
        catch CocoaError.fileReadNoSuchFile { return nil }
    }

    private func save(_ next: Journal) throws {
        guard readError == nil else { throw JournalError.readOnly }
        try next.validate()
        let data = try JSONEncoder().encode(next)
        try data.write(to: file, options: [.atomic, .completeFileProtectionUnlessOpen])
        journal = next
    }

    func update(_ entry: Transaction) throws {
        var next = journal
        if let idx = next.entries.firstIndex(where: { $0.id == entry.id }) {
            guard next.entries[idx].book == entry.book else { throw JournalError.invalid }
            next.entries[idx] = entry
        } else {
            next.entries.append(entry)
        }
        try save(next)
    }

    func remove(_ entry: Transaction) throws {
        var next = journal
        next.entries.removeAll { $0.id == entry.id && $0.book == entry.book }
        try save(next)
    }

    func removeCategory(_ plan: CategoryRemoval, movingTo destination: CategoryChoice?) throws {
        // Recheck what the user confirmed before mutating either the tree or its entries.
        guard try journal.removalPlan(for: plan.source) == plan else { throw JournalError.categoryChanged }
        var next = journal
        let ids = plan.entryIDs
        if !ids.isEmpty {
            guard let destination, plan.destinations.contains(destination) else { throw JournalError.transferRequired }
            for i in next.entries.indices where ids.contains(next.entries[i].id) {
                next.entries[i].category = destination.primary.id
                next.entries[i].subcategory = destination.secondary?.id
            }
        } else if destination != nil { throw JournalError.categoryChanged }
        next.categories.removeAll { $0.id == plan.source.id || $0.parentID == plan.source.id }
        try save(next)
        lastCategoryChange = CategoryChange(source: plan.source, destination: destination)
    }

    func saveCategory(_ name: String, book: Book, flow: Flow, parent: Category?, existing: Category? = nil) throws -> Category {
        let label = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard (1...12).contains(label.count) else { throw JournalError.invalidName }
        guard parent == nil || label != Category.unspecified else { throw JournalError.reservedName }
        var category = existing ?? Category.custom(name: label, book: book, flow: flow, parent: parent)
        category.name = label
        try update(category)
        return category
    }

    func update(_ category: Category) throws {
        var category = category
        category.hidden = false
        var next = journal
        guard !next.categories.contains(where: {
            $0.id != category.id && $0.name == category.name && $0.book == category.book &&
                $0.flow == category.flow && $0.parentID == category.parentID
        }) else { throw JournalError.duplicate }
        if let idx = next.categories.firstIndex(where: { $0.id == category.id }) {
            let existing = next.categories[idx]
            guard existing.parentID == category.parentID, existing.book == category.book,
                  existing.flow == category.flow else { throw JournalError.invalid }
            next.categories[idx] = category
        } else {
            next.categories.append(category)
        }
        try save(next)
    }
}
