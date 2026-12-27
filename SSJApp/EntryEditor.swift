import SwiftUI

struct EntryEditor: View {
    let book: Book
    let original: Transaction?
    let onChange: (Transaction?) -> Void
    @Environment(LedgerStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var draft: EntryDraft
    @State private var choosing = false
    @State private var managing = false
    @State private var confirmDelete = false
    @State private var saving = false
    @State private var savedCount = 0
    @State private var error: String?
    @FocusState private var editingAmount: Bool
    @FocusState private var editingNote: Bool

    init(book: Book, original: Transaction? = nil, onChange: @escaping (Transaction?) -> Void = { _ in }) {
        self.book = book
        self.original = original
        self.onChange = onChange
        _draft = State(initialValue: EntryDraft(original: original))
    }

    private var savedEntry: Transaction? {
        guard let original else { return nil }
        return store.journal.entries.first { $0.id == original.id }
    }

    private var choice: CategoryChoice? {
        draft.selection(in: store.journal, book: book)
    }

    private var personal: Bool { book == .personal }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                ScrollView {
                    VStack(spacing: 12) {
                        Picker("收支", selection: $draft.flow) {
                            ForEach(Flow.allCases) { Text($0.title).tag($0) }
                        }
                        .pickerStyle(.segmented)
                        .onChange(of: draft.flow) {
                            draft.primaryID = draft.flow == savedEntry?.flow ? savedEntry?.category : nil
                            draft.secondaryID = draft.flow == savedEntry?.flow ? savedEntry?.subcategory : nil
                        }
                        amountInput.ledgerChange(savedCount).ledgerChange(draft.flow)
                        if !personal { businessCategories.ledgerSwap(draft.flow) }
                        details.ledgerChange(choice)
                    }.padding(.horizontal, 16).padding(.vertical, 9)
                }
                .scrollDismissesKeyboard(.interactively)
                actions.ledgerChange(Money.parse(draft.amount) != nil)
            }
            .background(Color.ivory)
            .navigationTitle(book.rawValue + (original == nil ? " · 记一笔" : " · 编辑流水"))
            .navigationBarTitleDisplayMode(.inline)
            .navigationDestination(isPresented: $choosing) {
                if let choice {
                    PersonalCategoryPicker(flow: draft.flow, choice: choice) { picked in
                        draft.choose(picked)
                        choosing = false
                        if draft.amount.isEmpty { editingAmount = true }
                    }
                }
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                if original != nil {
                    ToolbarItem(placement: .primaryAction) {
                        Button("删除", systemImage: "trash", role: .destructive) { confirmDelete = true }
                    }
                }
                if personal && (editingAmount || editingNote) {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("收起键盘", systemImage: "keyboard.chevron.compact.down") { hideKeyboard() }
                    }
                }
                if !personal {
                    ToolbarItemGroup(placement: .keyboard) {
                        Spacer()
                        Button("完成") { hideKeyboard() }
                    }
                }
            }
            .onAppear { if original == nil && draft.amount.isEmpty { editingAmount = true } }
            .sheet(isPresented: $managing) {
                CategoryManager(book: book, flow: draft.flow) { created in
                    if created.flow == draft.flow { draft.primaryID = created.id }
                }.ledgerSheet()
            }
            .confirmationDialog("删除这笔流水？", isPresented: $confirmDelete, titleVisibility: .visible) {
                Button("删除", role: .destructive) {
                    guard let original else { return }
                    do {
                        try store.remove(original)
                        onChange(nil)
                        dismiss()
                    } catch { self.error = error.localizedDescription }
                }
                Button("取消", role: .cancel) {}
            } message: {
                Text("这笔流水会从" + book.rawValue + "中删除，统计也会更新。")
            }
            .errorAlert($error)
        }
        .onChange(of: store.lastCategoryChange) { _, change in
            if let change { draft.redirect(change) }
        }
    }

    private func hideKeyboard() {
        editingAmount = false
        editingNote = false
    }

    private var amountInput: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(draft.flow.title + "金额").contentTransition(.opacity)
                Spacer()
                if savedCount > 0 {
                    Label("已保存 \(savedCount) 笔", systemImage: "checkmark.circle")
                        .contentTransition(.numericText(value: Double(savedCount)))
                        .transition(.opacity.combined(with: .offset(y: 4)))
                }
            }.font(.subheadline).foregroundStyle(Color.ivory)
            HStack(spacing: 6) {
                Text("¥").font(.figure(30))
                TextField("金额", text: $draft.amount, prompt: Text("0.00").foregroundColor(Color.gold.opacity(0.55)))
                    .keyboardType(.decimalPad).focused($editingAmount)
                    .font(.figure(36)).minimumScaleFactor(0.55)
            }.foregroundStyle(Color.gold).tint(.gold)
            if !draft.amount.isEmpty && Money.parse(draft.amount) == nil {
                Text("请输入大于零的金额，整数最多 11 位，小数最多两位。").font(.footnote)
                    .foregroundStyle(Color.ivory)
            }
        }.padding(.horizontal, 18).padding(.vertical, 11).background(Color.palace, in: RoundedRectangle(cornerRadius: 18))
    }

    private var details: some View {
        VStack(spacing: 0) {
            if personal, let choice {
                Button {
                    hideKeyboard()
                    draft.choose(choice)
                    choosing = true
                } label: {
                    HStack(spacing: 9) {
                        Text("分类")
                        Spacer()
                        Badge(icon: choice.icon, size: 32)
                        Text(choice.title).fontWeight(.medium).lineLimit(1).minimumScaleFactor(0.67)
                            .contentTransition(.opacity)
                        Image(systemName: "chevron.right").font(.footnote).foregroundStyle(Color.tile)
                    }.frame(minHeight: 52).contentShape(Rectangle())
                }.buttonStyle(LedgerPress(scale: 0.985))
                Divider()
                noteInput
                Divider()
            }
            DatePicker("日期", selection: $draft.date,
                       in: JournalDate.date(19000101)...JournalDate.date(21001231),
                       displayedComponents: .date)
                .frame(minHeight: 49)
            if !personal {
                Divider()
                noteInput
            }
        }.padding(.horizontal, 16).padding(.vertical, 3)
            .foregroundStyle(Color.ink).background(.white, in: RoundedRectangle(cornerRadius: 16))
    }

    private var noteInput: some View {
        HStack {
            Text("备注")
            TextField("选填", text: $draft.note).multilineTextAlignment(.trailing)
                .focused($editingNote).submitLabel(.done)
        }.frame(minHeight: 47)
    }

    private var businessCategories: some View {
        let categories = store.journal.categories(in: book, for: draft.flow)
        return VStack(spacing: 9) {
            HStack {
                Text("分类").font(.heading(18)).foregroundStyle(Color.palace)
                Spacer()
                Button("分类管理", systemImage: "slider.horizontal.3") {
                    hideKeyboard()
                    managing = true
                }.font(.subheadline)
            }
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 68), spacing: 8)], spacing: 8) {
                ForEach(categories) { item in
                    let active = choice?.primary.id == item.id
                    Button {
                        draft.primaryID = item.id
                        if Money.parse(draft.amount) != nil { editingAmount = false }
                    } label: {
                        VStack(spacing: 6) {
                            Image(systemName: item.icon).font(.system(size: 19, weight: .regular))
                                .foregroundStyle(active ? Color.gold : Color.palace)
                            Text(item.name).font(.subheadline).foregroundStyle(active ? Color.ivory : Color.ink)
                                .lineLimit(1).minimumScaleFactor(0.7)
                        }
                        .frame(maxWidth: .infinity, minHeight: 54)
                        .background(active ? Color.palace : .white, in: RoundedRectangle(cornerRadius: 13))
                    }.buttonStyle(LedgerPress()).accessibilityAddTraits(active ? [.isSelected] : [])
                }
            }
        }
    }

    private var actions: some View {
        let valid = !saving && Money.parse(draft.amount) != nil && choice != nil
        let finished = savedCount > 0 && draft.amount.isEmpty && draft.note.isEmpty
        return HStack(spacing: 12) {
            if personal && original == nil {
                Button { save(continueAdding: true) } label: {
                    Text("再记一笔").font(.headline).foregroundStyle(Color.palace)
                        .frame(maxWidth: .infinity, minHeight: 50)
                        .overlay(Capsule().stroke(Color.palace, lineWidth: 1))
                }.buttonStyle(LedgerPress()).disabled(!valid).opacity(valid ? 1 : 0.55)
            }
            SaveButton(title: personal ? "完成" : "保存到" + book.rawValue) {
                if finished { dismiss() }
                else { save(continueAdding: false) }
            }.disabled(!valid && !finished).opacity(valid || finished ? 1 : 0.55)
        }.padding(.horizontal).padding(.vertical, 10)
    }

    private func save(continueAdding: Bool) {
        guard !saving else { return }
        saving = true
        do {
            let entry = try draft.save(to: store, book: book, original: original, continueAdding: continueAdding)
            onChange(entry)
            if continueAdding {
                savedCount += 1
                editingNote = false
                editingAmount = true
                saving = false
            } else {
                dismiss()
            }
        } catch {
            saving = false
            self.error = error.localizedDescription
        }
    }
}

private struct PersonalCategoryPicker: View {
    let flow: Flow
    let choice: CategoryChoice
    let select: (CategoryChoice) -> Void
    @Environment(LedgerStore.self) private var store
    @State private var primaryID: String
    @State private var query = ""
    @State private var managing = false
    @State private var creating = false
    @State private var parent: Category?
    @State private var name = ""
    @State private var error: String?
    @State private var created: Category?
    @FocusState private var searching: Bool

    init(flow: Flow, choice: CategoryChoice, select: @escaping (CategoryChoice) -> Void) {
        self.flow = flow
        self.choice = choice
        self.select = select
        _primaryID = State(initialValue: choice.primary.id)
    }

    var body: some View {
        VStack(spacing: 13) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(Color.tile)
                TextField("搜索一级或二级分类", text: $query).focused($searching).submitLabel(.search)
                if !query.isEmpty {
                    Button("清空", systemImage: "xmark.circle.fill") { query = "" }
                        .labelStyle(.iconOnly).foregroundStyle(Color.tile)
                }
            }.card(padding: 13)
            if query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                recent
                columns
            } else {
                searchResults
            }
        }
        .ledgerChange(query.isEmpty)
        .ledgerChange(searching)
        .padding(.horizontal, 12).padding(.top, 8)
        .background(Color.ivory)
        .navigationTitle("选择" + flow.title + "分类")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button("管理") {
                    searching = false
                    managing = true
                }
            }
        }
        .onChange(of: store.lastCategoryChange) { _, change in
            if let change, primaryID == change.source.id {
                primaryID = change.destination?.primary.id ?? ""
            }
        }
        .sheet(isPresented: $managing, onDismiss: afterManaging) {
            CategoryManager(book: .personal, flow: flow) { item in
                if item.flow == flow { created = item }
            }.ledgerSheet()
        }
        .alert(parent == nil ? "新增一级分类" : "新增二级分类", isPresented: $creating) {
            TextField("分类名称", text: $name)
            Button("取消", role: .cancel) {}
            Button("保存") {
                do {
                    let item = try store.saveCategory(name, book: .personal, flow: flow, parent: parent)
                    select(CategoryChoice(primary: parent ?? item, secondary: parent == nil ? nil : item))
                } catch { self.error = error.localizedDescription }
            }
        }
        .errorAlert($error)
    }

    @ViewBuilder
    private var recent: some View {
        let choices = store.journal.recentChoices(for: flow)
        if !choices.isEmpty && !searching {
            VStack(alignment: .leading, spacing: 9) {
                Text("最近使用").font(.heading(16)).foregroundStyle(Color.palace)
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: 3), spacing: 7) {
                    ForEach(choices) { item in
                        let active = choice.id == item.id
                        Button { select(item) } label: {
                            Text(item.secondary?.name ?? item.primary.name)
                                .font(.subheadline.weight(active ? .semibold : .regular))
                                .foregroundStyle(active ? Color.ivory : Color.ink)
                                .lineLimit(1).minimumScaleFactor(0.7)
                                .frame(maxWidth: .infinity, minHeight: 40)
                                .background(active ? Color.palace : .white, in: RoundedRectangle(cornerRadius: 12))
                        }.buttonStyle(LedgerPress()).accessibilityLabel(item.title).accessibilityAddTraits(active ? [.isSelected] : [])
                    }
                }
            }
        }
    }

    private var columns: some View {
        let categories = store.journal.categories(in: .personal, for: flow)
        let active = categories.first { $0.id == primaryID } ?? categories.first
        return HStack(alignment: .top, spacing: 0) {
            VStack(spacing: 0) {
                columnTitle("一级分类", parent: nil)
                ScrollView {
                    LazyVStack(spacing: 0) {
                        ForEach(categories) { category in
                            let selected = category.id == active?.id
                            Button {
                                searching = false
                                primaryID = category.id
                            } label: {
                                HStack(spacing: 8) {
                                    Text(category.name).font(.body.weight(selected ? .semibold : .regular))
                                        .foregroundStyle(selected ? Color.ivory : Color.ink)
                                        .lineLimit(2).minimumScaleFactor(0.75)
                                    Spacer(minLength: 0)
                                }.padding(.horizontal, 17).frame(minHeight: 49)
                                    .background(selected ? Color.palace : Color.clear)
                                    .ledgerChange(selected)
                                    .contentShape(Rectangle())
                            }.buttonStyle(LedgerPress()).accessibilityAddTraits(selected ? [.isSelected] : [])
                        }
                    }
                }.scrollDismissesKeyboard(.interactively)
            }.frame(maxWidth: 128).background(Color.palace.opacity(0.045))
            if let active {
                VStack(spacing: 0) {
                    columnTitle("二级分类", parent: active)
                    ScrollView {
                        LazyVStack(spacing: 0) {
                            ForEach(store.journal.categories(in: .personal, for: flow, parent: active.id)) { child in
                                row(CategoryChoice(primary: active, secondary: child))
                            }
                            row(CategoryChoice(primary: active, secondary: nil))
                        }
                    }.scrollDismissesKeyboard(.interactively).ledgerSwap(active.id).clipped()
                }
            }
        }.background(.white).clipShape(RoundedRectangle(cornerRadius: 16)).padding(.bottom, 8)
    }

    private func columnTitle(_ title: String, parent: Category?) -> some View {
        HStack(spacing: 0) {
            Text(title).font(.heading(16)).foregroundStyle(Color.palace)
            Spacer(minLength: 0)
            Button {
                searching = false
                self.parent = parent
                name = store.journal.suggestedName(in: .personal, for: flow, parent: parent)
                creating = true
            } label: {
                Image(systemName: "plus").font(.system(size: 16)).foregroundStyle(Color.palace)
                    .frame(width: 44, height: 46)
            }.buttonStyle(LedgerPress(scale: 0.93)).accessibilityLabel("新增" + title)
        }
        .padding(.leading, 13).padding(.trailing, 3).overlay(alignment: .bottom) { Color.rule.frame(height: 0.6) }
    }

    private var searchResults: some View {
        let matches = store.journal.matchingChoices(for: flow, query: query)
        return ScrollView {
            LazyVStack(spacing: 0) {
                if matches.isEmpty {
                    Text("没有找到匹配的分类").foregroundStyle(Color.tile).padding(.vertical, 42)
                }
                ForEach(matches) { item in row(item, showParent: true) }
            }.background(.white, in: RoundedRectangle(cornerRadius: 16))
                .ledgerChange(matches.map(\.id))
        }.scrollDismissesKeyboard(.interactively)
    }

    private func row(_ item: CategoryChoice, showParent: Bool = false) -> some View {
        let active = choice.id == item.id
        return Button { select(item) } label: {
            HStack(spacing: 11) {
                Text(showParent ? item.title : item.secondary?.name ?? Category.unspecified)
                    .font(.body.weight(active ? .semibold : .regular)).lineLimit(2)
                    .foregroundStyle(active ? Color.palace : Color.ink)
                Spacer()
                if active { Image(systemName: "checkmark").font(.body.bold()).foregroundStyle(Color.palace) }
            }.frame(minHeight: 49).contentShape(Rectangle())
                .overlay(alignment: .bottom) { Color.rule.frame(height: 0.6) }.padding(.horizontal, 15)
        }.buttonStyle(LedgerPress()).accessibilityAddTraits(active ? [.isSelected] : [])
    }

    private func afterManaging() {
        defer { created = nil }
        let index = store.journal.categoryIndex
        guard let id = created?.id, let item = index[id] else { return }
        if let parentID = item.parentID, let primary = index[parentID] {
            select(CategoryChoice(primary: primary, secondary: item))
        } else if item.parentID == nil {
            select(CategoryChoice(primary: item, secondary: nil))
        }
    }
}

struct CategoryManager: View {
    let book: Book
    let onCreate: (Category) -> Void
    @State private var flow: Flow
    @State private var changed: Category?
    @State private var parent: Category?
    @State private var name = ""
    @State private var editing = false
    @State private var removal: CategoryRemoval?
    @State private var error: String?
    @Environment(LedgerStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    init(book: Book, flow: Flow = .expense, parent: Category? = nil,
         onCreate: @escaping (Category) -> Void = { _ in }) {
        self.onCreate = onCreate
        self.book = book
        _flow = State(initialValue: parent?.flow ?? flow)
        _parent = State(initialValue: parent)
    }

    var body: some View {
        let all = store.journal.categories(in: book, for: flow, parent: parent?.id)
        NavigationStack {
            VStack(spacing: 0) {
                if parent == nil {
                    Picker("收支", selection: $flow) {
                        ForEach(Flow.allCases) { Text($0.title).tag($0) }
                    }.pickerStyle(.segmented).padding(.horizontal)
                }
                List {
                    Section {
                        if all.isEmpty {
                            Text("暂无二级分类，记账时可选「未细分」。")
                                .font(.subheadline).foregroundStyle(Color.tile)
                        }
                        ForEach(all) { row($0) }
                    }
                }
                .scrollContentBackground(.hidden)
                .contentMargins(.top, 12, for: .scrollContent)
                .ledgerChange(all)
                .ledgerSwap(parent?.id ?? flow.rawValue, offset: parent == nil ? -18 : 18)
                .clipped()
                SaveButton(title: parent == nil ? "新增" + flow.title + "分类" : "新增二级分类") { begin(nil) }.padding()
            }
            .navigationTitle(parent.map { $0.name + " · 二级分类" } ?? (book.rawValue + " · 分类管理"))
            .navigationBarTitleDisplayMode(.inline)
            .background(Color.ivory)
            .toolbar {
                if parent != nil {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("返回", systemImage: "chevron.left") { parent = nil }
                    }
                }
                ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } }
            }
            .alert(changed == nil ? (parent == nil ? "新增分类" : "新增二级分类") : "修改名称", isPresented: $editing) {
                TextField("分类名称", text: $name)
                Button("取消", role: .cancel) {}
                Button("保存") {
                    do {
                        let item = try store.saveCategory(name, book: book, flow: flow, parent: parent, existing: changed)
                        if changed == nil { onCreate(item) }
                    } catch { self.error = error.localizedDescription }
                }
            }
            .sheet(item: $removal) { plan in CategoryDeletion(plan: plan).ledgerSheet() }
            .alert("无法修改分类", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
                Button("知道了", role: .cancel) {}
            } message: { Text(error ?? "") }
        }
    }

    private func row(_ item: Category) -> some View {
        HStack(spacing: 13) {
            if book == .personal && parent == nil {
                Button {
                    parent = item
                } label: {
                    HStack(spacing: 7) {
                        nameLabel(item)
                        Image(systemName: "chevron.right").font(.caption).foregroundStyle(Color.tile)
                        Spacer(minLength: 0)
                    }.frame(minHeight: 42).contentShape(Rectangle())
                }.buttonStyle(LedgerPress(scale: 0.985)).accessibilityHint("管理二级分类")
            } else {
                nameLabel(item)
                Spacer(minLength: 0)
            }
            Menu {
                Button("改名") { begin(item) }
                Button(item.pinned ? "取消置顶" : "置顶") {
                    var revised = item
                    revised.pinned.toggle()
                    apply(revised)
                }
            } label: {
                Text("编辑").font(.subheadline).frame(minWidth: 40, minHeight: 42)
            }.accessibilityLabel("编辑" + item.name)
            Button(role: .destructive) {
                do { removal = try store.journal.removalPlan(for: item) }
                catch { self.error = error.localizedDescription }
            } label: {
                Text("删除").font(.subheadline).foregroundStyle(Color(hex: 0x994F44))
                    .frame(minWidth: 40, minHeight: 42)
            }.buttonStyle(LedgerPress()).accessibilityLabel("删除" + item.name)
        }
        .listRowInsets(EdgeInsets(top: 3, leading: 15, bottom: 3, trailing: 12))
    }

    private func nameLabel(_ item: Category) -> some View {
        HStack(spacing: 5) {
            Text(item.name).foregroundStyle(Color.ink).lineLimit(2)
            if item.pinned { Text("置顶").font(.caption).foregroundStyle(Color.tile) }
        }
    }

    private func begin(_ category: Category?) {
        changed = category
        name = category?.name ?? store.journal.suggestedName(in: book, for: flow, parent: parent)
        editing = true
    }

    private func apply(_ category: Category) {
        do { try store.update(category) }
        catch { self.error = error.localizedDescription }
    }
}

private struct CategoryDeletion: View {
    let plan: CategoryRemoval
    @Environment(LedgerStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var destination: CategoryChoice?
    @State private var confirming = false
    @State private var error: String?

    private var hasEntries: Bool { !plan.entries.isEmpty }

    private func title(_ choice: CategoryChoice) -> String {
        choice.primary.book == .personal ? choice.title : choice.primary.name
    }

    private var warning: String {
        var text = "将删除「" + plan.source.name + "」"
        if !plan.descendants.isEmpty {
            text += "及其 \(plan.descendants.count) 个二级分类"
        }
        if !hasEntries { return text + "。此分类下没有流水，删除后无法撤销。" }
        text += "。共 \(plan.entries.count) 笔流水"
        if let destination { return text + "将转入「" + title(destination) + "」。" }
        return text + "，请选择转入分类。"
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        VStack(alignment: .leading, spacing: 9) {
                            Text(plan.source.book.rawValue + " · " + plan.source.flow.title)
                                .font(.heading(18)).foregroundStyle(Color.palace)
                            Text(warning).lineSpacing(4).foregroundStyle(Color.ink)
                        }.frame(maxWidth: .infinity, alignment: .leading).card()
                        if hasEntries {
                            Text("转入分类").font(.heading(18)).foregroundStyle(Color.palace)
                            VStack(spacing: 0) {
                                ForEach(plan.destinations) { option in
                                    optionRow(option)
                                }
                            }.background(.white, in: RoundedRectangle(cornerRadius: 16))
                        }
                    }.padding()
                }
                SaveButton(title: hasEntries ? "转移流水并删除" : "确认删除") {
                    if hasEntries { confirming = true }
                    else { remove() }
                }.disabled(hasEntries && destination == nil)
                    .opacity(hasEntries && destination == nil ? 0.5 : 1)
                    .padding()
            }
            .ledgerChange(destination)
            .background(Color.ivory)
            .navigationTitle("删除分类")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
            }
            .alert("确认删除分类？", isPresented: $confirming) {
                Button("确认转移并删除", role: .destructive) { remove() }
                Button("取消", role: .cancel) {}
            } message: { Text(warning + "删除后无法撤销。") }
            .errorAlert($error)
        }.presentationDetents(hasEntries ? [.large] : [.medium])
    }

    private func remove() {
        do {
            try store.removeCategory(plan, movingTo: destination)
            dismiss()
        } catch { self.error = error.localizedDescription }
    }

    private func optionRow(_ item: CategoryChoice) -> some View {
        let active = item == destination
        return Button {
            destination = item
        } label: {
            HStack {
                Text(title(item)).foregroundStyle(active ? Color.palace : Color.ink)
                Spacer()
                if active { Image(systemName: "checkmark").foregroundStyle(Color.palace) }
            }
            .padding(.horizontal, 16).frame(minHeight: 50)
            .background(active ? Color.gold.opacity(0.16) : Color.clear)
            .contentShape(Rectangle())
            .overlay(alignment: .bottom) { Color.rule.frame(height: 0.6).padding(.horizontal, 16) }
        }.buttonStyle(LedgerPress()).accessibilityAddTraits(active ? [.isSelected] : [])
    }
}
