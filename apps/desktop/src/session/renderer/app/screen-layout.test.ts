import { describe, expect, it } from 'vitest';
import { contentKey, MAX_SCREEN_BLOCKS, ScreenLayoutStore } from './screen-layout';
import { alignSessionProjectReferences } from '@shared/core/projects/session-project-references';

const s = (sessionId: string) => ({ projectId: 'p', sessionId });
/** 左边列表认一块的那个键。 */
const k = (sessionId: string) => contentKey({ kind: 'session', ...s(sessionId) });
const sessionsOn = (screen: ScreenLayoutStore) => screen.sessions.map((entry) => entry.sessionId);
const focusedSession = (screen: ScreenLayoutStore) => screen.focusedSession?.sessionId;

describe('一屏几块(spec session-page,#7052)', () => {
  it('discards retired sample blocks without dropping real groups or parked layouts', () => {
    const screen = new ScreenLayoutStore();
    const snapshot = {
      layout: { split: 'horizontal', sizes: [50, 50], children: [{ pane: 'sample' }, { pane: 'real' }] },
      blocks: { sample: { kind: 'sample-project' }, real: { kind: 'chat', chatId: 'converted-real-group' } },
      focused: 'sample', entry: 'sample-project',
      parked: [{ layout: { pane: 'parked' }, blocks: { parked: { kind: 'chat', chatId: 'other-group' } }, focused: 'parked', entry: 'chat:other-group' }],
    } as unknown as Parameters<ScreenLayoutStore['restore']>[0];
    screen.restore(snapshot);
    expect([...screen.blocks.values()]).toEqual([{ kind: 'chat', chatId: 'converted-real-group' }]);
    expect(screen.focusedBlockId).toBe('real');
    expect(screen.entry).not.toBe('sample-project');
    expect(screen.parked).toHaveLength(1);
    expect(Object.values(screen.parked[0]!.blocks)).toEqual([{ kind: 'chat', chatId: 'other-group' }]);
  });

  it('keeps parked real groups when the retired sample was the only current block', () => {
    const screen = new ScreenLayoutStore();
    screen.restore({
      layout: { pane: 'sample' }, blocks: { sample: { kind: 'sample-project' } }, focused: 'sample',
      parked: [{ layout: { pane: 'real' }, blocks: { real: { kind: 'chat', chatId: 'real-group' } }, focused: 'real', entry: 'chat:real-group' }],
    } as unknown as Parameters<ScreenLayoutStore['restore']>[0]);
    expect([...screen.blocks.values()]).toEqual([{ kind: 'chat', chatId: 'real-group' }]);
  });

  it('keeps real parked groups parked when the saved screen was intentionally empty', () => {
    const screen = new ScreenLayoutStore();
    screen.restore({
      layout: null, blocks: {}, focused: null,
      parked: [{ layout: { pane: 'real' }, blocks: { real: { kind: 'chat', chatId: 'real-group' } }, focused: 'real', entry: 'chat:real-group' }],
    });
    expect(screen.order).toEqual([]);
    expect(screen.snapshot).toMatchObject({ layout: null, parked: [{ entry: 'chat:real-group' }] });
  });

  it('keeps the real half of a parked split after dropping its sample companion', () => {
    const screen = new ScreenLayoutStore();
    screen.restore({
      layout: { pane: 'current' }, blocks: { current: { kind: 'chat', chatId: 'current-group' } }, focused: 'current',
      parked: [{
        layout: { split: 'horizontal', sizes: [50, 50], children: [{ pane: 'sample' }, { pane: 'real' }] },
        blocks: { sample: { kind: 'sample-project' }, real: { kind: 'chat', chatId: 'converted-real-group' } }, focused: 'sample',
      }],
    } as unknown as Parameters<ScreenLayoutStore['restore']>[0]);
    expect(screen.parked).toHaveLength(1);
    expect(Object.values(screen.parked[0]!.blocks)).toEqual([{ kind: 'chat', chatId: 'converted-real-group' }]);
  });

  it('cold-restores a split with ordinary local and remote tasks unchanged while relocating only the migrated task', () => {
    const screen = new ScreenLayoutStore();
    screen.show({ sessionId: 'ordinary', projectId: 'user-project' });
    screen.showBeside({ sessionId: 'remote', projectId: 'remote-project~device' });
    screen.showBeside({ sessionId: 'assistant', projectId: 'legacy' });
    const saved = screen.snapshot;
    if (!saved) throw new Error('Expected a saved split layout');
    const aligned = alignSessionProjectReferences(saved, [
      { conversationId: 'ordinary', projectId: 'user-project' },
      { conversationId: 'remote', projectId: 'remote-project~device' },
      { conversationId: 'assistant', projectId: 'tasks' },
    ]);
    expect(aligned.layout).toBe(saved.layout);
    expect(aligned.focused).toBe(saved.focused);
    const again = new ScreenLayoutStore();
    again.restore(aligned);
    expect(again.sessions.map(({ sessionId, projectId }) => ({ sessionId, projectId }))).toEqual([
      { sessionId: 'ordinary', projectId: 'user-project' },
      { sessionId: 'remote', projectId: 'remote-project~device' },
      { sessionId: 'assistant', projectId: 'tasks' },
    ]);
    expect(again.focusedSession?.sessionId).toBe('assistant');
    expect(again.snapshot?.layout).toEqual(saved.layout);
  });

  it('第一次看一条会话:屏上一块,就是它', () => {
    const screen = new ScreenLayoutStore();
    screen.show(s('a'));
    expect(sessionsOn(screen)).toEqual(['a']);
    expect(focusedSession(screen)).toBe('a');
  });

  it('点左边一行(#7097):组外的一条 → 它单独一屏、那组原样收着;组里的一条 → 整组回来,正看着它那块', () => {
    const screen = new ScreenLayoutStore();
    screen.show(s('a'));
    screen.showBeside(s('b'));
    expect(sessionsOn(screen)).toEqual(['a', 'b']);
    expect(focusedSession(screen)).toBe('b');

    // ❌ 只换掉正看着的那一块(owner 10-10:「另一个被拼的会话还留在那里」)
    screen.show(s('c'));
    expect(sessionsOn(screen)).toEqual(['c']);
    expect(screen.joinedGroups).toEqual([{ members: [k('a'), k('b')], onScreen: false }]);

    screen.show(s('a'));
    expect(sessionsOn(screen)).toEqual(['a', 'b']);
    expect(focusedSession(screen)).toBe('a');
    expect(screen.joinedGroups).toEqual([{ members: [k('a'), k('b')], onScreen: true }]);

    // 再去组外,再点回组里另一条:整组回来,正看着点的那条
    screen.show(s('c'));
    screen.show(s('b'));
    expect(sessionsOn(screen)).toEqual(['a', 'b']);
    expect(focusedSession(screen)).toBe('b');
    // 单独看过的 c 不是组,不记着
    expect(screen.parked).toHaveLength(0);
  });

  it('⌘ 点一条在别的组里的:从那组挪过来,那组只剩一块就散了(一条只在一组里)', () => {
    const screen = new ScreenLayoutStore();
    screen.show(s('a'));
    screen.showBeside(s('b'));
    screen.show(s('c'));
    screen.showBeside(s('d'));
    expect(screen.joinedGroups.map((group) => group.members)).toEqual([[k('c'), k('d')], [k('a'), k('b')]]);

    screen.showBeside(s('b'));
    expect(sessionsOn(screen)).toEqual(['c', 'd', 'b']);
    expect(screen.joinedGroups).toEqual([{ members: [k('c'), k('d'), k('b')], onScreen: true }]);
    expect(screen.parked).toHaveLength(0);
    // a 不在任何组了:点它就是它单独一屏
    screen.show(s('a'));
    expect(sessionsOn(screen)).toEqual(['a']);
  });

  it('组员照屏上从左上到右下;挪块跟着变;拿到只剩一块 = 这组散了', () => {
    const screen = new ScreenLayoutStore();
    screen.show(s('b'));
    screen.placeAt({ kind: 'session', ...s('a') }, screen.blockOfSession('b')!, 'left');
    screen.showBeside(s('c'));
    expect(screen.joinedGroups[0].members).toEqual([k('a'), k('c'), k('b')]);

    screen.placeAt({ kind: 'session', ...s('b') }, screen.blockOfSession('a')!, 'left');
    expect(screen.joinedGroups[0].members).toEqual([k('b'), k('a'), k('c')]);

    screen.close(screen.blockOfSession('b')!);
    expect(screen.joinedGroups[0].members).toEqual([k('a'), k('c')]);
    screen.close(screen.blockOfSession('c')!);
    expect(screen.joinedGroups).toEqual([]);
  });

  it('splitKeys:并排着的每一块装的什么(一块时为空,收起来的组不算)', () => {
    const screen = new ScreenLayoutStore();
    screen.show(s('a'));
    expect(screen.splitKeys).toEqual([]);
    screen.showBeside({ kind: 'chat', chatId: 't' });
    expect(screen.splitKeys).toEqual(['session:a', 'chat:t']);
    screen.show(s('e'));
    expect(screen.splitKeys).toEqual([]);
  });

  it('收着的组里的会话没了 / 开成窗:从那组拿走,不到两块就散了', () => {
    const screen = new ScreenLayoutStore();
    screen.show(s('a'));
    screen.showBeside(s('b'));
    screen.showBeside(s('c'));
    screen.show(s('x'));
    screen.forgetSession('b');
    expect(screen.joinedGroups).toEqual([{ members: [k('a'), k('c')], onScreen: false }]);
    screen.release({ kind: 'session', ...s('a') });
    expect(screen.parked).toHaveLength(0);
    expect(sessionsOn(screen)).toEqual(['x']);
  });

  it('⌘ 点并排放在正看着那块右边;四块满了不接', () => {
    const screen = new ScreenLayoutStore();
    screen.show(s('a'));
    for (const id of ['b', 'c', 'd']) expect(screen.showBeside(s(id))).toBe(true);
    expect(screen.order).toHaveLength(MAX_SCREEN_BLOCKS);
    expect(screen.showBeside(s('e'))).toBe(false);
    expect(sessionsOn(screen)).not.toContain('e');
  });

  it('拖到一块的边上 = 那边分出一块;它本来在屏上 = 那块挪过去(不多出一块);它自己那块的边上不接', () => {
    const screen = new ScreenLayoutStore();
    screen.show(s('a'));
    const a = screen.blockOfSession('a')!;
    expect(screen.placeAt({ kind: 'session', ...s('b') }, a, 'bottom')).toBe(true);
    expect(screen.layout).toMatchObject({ type: 'split', orientation: 'vertical' });
    expect(sessionsOn(screen)).toEqual(['a', 'b']);

    const b = screen.blockOfSession('b')!;
    expect(screen.canPlaceAt({ kind: 'session', ...s('b') }, b)).toBe(false);
    expect(screen.placeAt({ kind: 'session', ...s('a') }, b, 'right')).toBe(true);
    expect(screen.order).toHaveLength(2);
    expect(sessionsOn(screen)).toEqual(['b', 'a']);
    expect(screen.layout).toMatchObject({ type: 'split', orientation: 'horizontal' });
  });

  it('满了:屏外的东西拖到边上不接;屏上那几块之间照样能挪', () => {
    const screen = new ScreenLayoutStore();
    screen.show(s('a'));
    for (const id of ['b', 'c', 'd']) screen.showBeside(s(id));
    const a = screen.blockOfSession('a')!;
    expect(screen.canPlaceAt({ kind: 'session', ...s('e') }, a)).toBe(false);
    expect(screen.canPlaceAt({ kind: 'session', ...s('d') }, a)).toBe(true);
  });

  it('关掉一块:它从屏上拿走,正看着的跟到旁边那块;只剩一块时不关', () => {
    const screen = new ScreenLayoutStore();
    screen.show(s('a'));
    screen.showBeside(s('b'));
    const b = screen.blockOfSession('b')!;
    expect(screen.close(b)).toBe(true);
    expect(sessionsOn(screen)).toEqual(['a']);
    expect(focusedSession(screen)).toBe('a');
    expect(screen.close(screen.blockOfSession('a')!)).toBe(false);
  });

  it('App 单独一块也是这组的一块:去看组外的会话,App 跟着这组收起来;回到这组它也回来(点会话、点 App 都一样)', () => {
    const screen = new ScreenLayoutStore();
    screen.show(s('a'));
    const a = screen.blockOfSession('a')!;
    screen.placeAt({ kind: 'app', tabKind: 'x.clock' }, a, 'right');
    expect(screen.blockOfApp('x.clock')).toBeDefined();
    expect(screen.focusedSession).toBeUndefined();
    // 组员不分种类;列表里有哪几行由列表自己认(左边列表里没有 App)
    expect(screen.joinedGroups).toEqual([{ members: [k('a'), 'app:x.clock'], onScreen: true }]);

    screen.show(s('b'));
    expect(sessionsOn(screen)).toEqual(['b']);
    expect(screen.blockOfApp('x.clock')).toBeUndefined();
    expect(screen.parked).toHaveLength(1);

    screen.show(s('a'));
    expect(screen.blockOfApp('x.clock')).toBeDefined();
    expect(focusedSession(screen)).toBe('a');

    screen.show(s('b'));
    screen.show({ kind: 'app', tabKind: 'x.clock' });
    expect(sessionsOn(screen)).toEqual(['a']);
    expect(screen.focusedBlockId).toBe(screen.blockOfApp('x.clock'));
  });

  it('只有对话、只有 App 的一屏也是一组:切走收起来记着,点其中任一样整组回来', () => {
    const screen = new ScreenLayoutStore();
    const c1 = { kind: 'chat', chatId: 'c1' } as const;
    const c2 = { kind: 'chat', chatId: 'c2' } as const;
    screen.show(c1);
    screen.showBeside(c2);
    screen.show(s('a'));
    expect(screen.joinedGroups).toEqual([{ members: ['chat:c1', 'chat:c2'], onScreen: false }]);

    screen.show(c2);
    expect(screen.order.map((id) => screen.blocks.get(id))).toEqual([c1, c2]);
    expect(screen.focusedBlockId).toBe(screen.blockOf(c2));

    screen.show(s('b'));
    screen.placeAt({ kind: 'app', tabKind: 'x.clock' }, screen.blockOfSession('b')!, 'right');
    screen.placeAt({ kind: 'app', tabKind: 'x.notes' }, screen.blockOfApp('x.clock')!, 'right');
    screen.close(screen.blockOfSession('b')!);
    screen.show(s('c'));
    expect(screen.parked).toHaveLength(2);
    screen.show({ kind: 'app', tabKind: 'x.notes' });
    expect(screen.blockOfApp('x.clock')).toBeDefined();
    expect(screen.focusedBlockId).toBe(screen.blockOfApp('x.notes'));
  });

  it('对话没了(删掉、退出):它那块收掉,收起来的组里也一样', () => {
    const screen = new ScreenLayoutStore();
    screen.show({ kind: 'chat', chatId: 'c1' });
    screen.showBeside({ kind: 'chat', chatId: 'c2' });
    screen.showBeside(s('a'));
    screen.show(s('x'));
    screen.forgetContent({ kind: 'chat', chatId: 'c1' });
    expect(screen.joinedGroups).toEqual([{ members: ['chat:c2', k('a')], onScreen: false }]);
    screen.forgetContent({ kind: 'chat', chatId: 'c2' });
    expect(screen.parked).toHaveLength(0);
  });

  it('屏上只剩 App 块时看一条会话:它单独一屏(一块不是组,不记着)', () => {
    const screen = new ScreenLayoutStore();
    screen.show(s('a'));
    screen.placeAt({ kind: 'app', tabKind: 'x.clock' }, screen.blockOfSession('a')!, 'right');
    screen.close(screen.blockOfSession('a')!);
    expect(sessionsOn(screen)).toEqual([]);
    screen.show(s('b'));
    expect(screen.order.map((id) => screen.blocks.get(id)?.kind)).toEqual(['session']);
    expect(screen.parked).toHaveLength(0);
  });

  it('会话没了(归档、删除):它那块收掉;它是唯一一块就清空整屏', () => {
    const screen = new ScreenLayoutStore();
    screen.show(s('a'));
    screen.showBeside(s('b'));
    screen.forgetSession('b');
    expect(sessionsOn(screen)).toEqual(['a']);
    screen.forgetSession('a');
    expect(screen.layout).toBeNull();
    screen.show(s('c'));
    expect(sessionsOn(screen)).toEqual(['c']);
  });

  it('对半放不下(调用方量过):这一排一起均分', () => {
    const screen = new ScreenLayoutStore();
    screen.show(s('a'));
    screen.showBeside(s('b'));
    screen.placeAt({ kind: 'session', ...s('c') }, screen.blockOfSession('a')!, 'right', { even: true });
    expect(screen.layout).toMatchObject({ type: 'split', sizes: [34, 33, 33] });
  });

  it('存下来再读回:形状、每块装什么、正看着哪块都照旧;认不出的块丢掉', () => {
    const screen = new ScreenLayoutStore();
    screen.show(s('a'));
    screen.placeAt({ kind: 'session', ...s('b') }, screen.blockOfSession('a')!, 'bottom');
    screen.placeAt({ kind: 'app', tabKind: 'x.clock' }, screen.blockOfSession('b')!, 'right');
    screen.focus(screen.blockOfSession('a')!);
    const saved = JSON.parse(JSON.stringify(screen.snapshot));

    const again = new ScreenLayoutStore();
    again.restore(saved);
    expect(sessionsOn(again)).toEqual(['a', 'b']);
    expect(again.blockOfApp('x.clock')).toBeDefined();
    expect(focusedSession(again)).toBe('a');
    expect(again.layout).toMatchObject({ type: 'split', orientation: 'vertical' });

    // 新分出来的块不和读回来的撞号
    again.showBeside(s('c'));
    expect(new Set(again.order).size).toBe(again.order.length);

    const broken = new ScreenLayoutStore();
    broken.restore({ ...saved, blocks: { ...saved.blocks, 'block-x': { kind: 'nope' } } });
    expect(broken.order).toHaveLength(3);

    // 同一条会话、同一个 App 在记录里出现两次:只留一块
    const doubled = new ScreenLayoutStore();
    doubled.restore({
      ...saved,
      blocks: { ...saved.blocks, 'block-y': { kind: 'session', ...s('a') }, 'block-z': { kind: 'app', tabKind: 'x.clock' } },
    });
    expect(sessionsOn(doubled)).toEqual(['a', 'b']);
    expect(doubled.order).toHaveLength(3);

    // 形状那半坏了:当没存过,这屏一点不动 —— ❌ 块记着、形状没有
    const mangled = new ScreenLayoutStore();
    mangled.restore({ ...saved, layout: { split: 'vertical' } as never });
    expect(mangled.blocks.size).toBe(0);
    expect(mangled.blockOfSession('a')).toBeUndefined();
    // 之后点左边那一行:它照常摆出来,❌ 当成「已经摆着」去找一块画不出来的块
    mangled.show(s('a'));
    expect(sessionsOn(mangled)).toEqual(['a']);
    expect(focusedSession(mangled)).toBe('a');
  });

  it('存下来再读回:收着的组也照旧(重启后点组里的一条整组回来);两组里重了的留先读到的,不到两块的不再是组', () => {
    const screen = new ScreenLayoutStore();
    screen.show(s('a'));
    screen.showBeside(s('b'));
    screen.show(s('c'));
    screen.showBeside(s('d'));
    screen.focus(screen.blockOfSession('c')!);
    const saved = JSON.parse(JSON.stringify(screen.snapshot));
    expect(saved.parked).toHaveLength(1);

    const again = new ScreenLayoutStore();
    again.restore(saved);
    expect(sessionsOn(again)).toEqual(['c', 'd']);
    expect(focusedSession(again)).toBe('c');
    expect(again.joinedGroups).toEqual([
      { members: [k('c'), k('d')], onScreen: true },
      { members: [k('a'), k('b')], onScreen: false },
    ]);
    again.show(s('b'));
    expect(sessionsOn(again)).toEqual(['a', 'b']);
    expect(focusedSession(again)).toBe('b');
    // 读回来之后新分出来的块不和收着的那组撞号
    again.show(s('e'));
    again.showBeside(s('f'));
    const ids = [...again.order, ...again.parked.flatMap((group) => Object.keys(group.blocks))];
    expect(new Set(ids).size).toBe(ids.length);

    // 收着的那组里有这屏已经有的会话:那块丢掉,剩一块就不再是组
    const doubled = new ScreenLayoutStore();
    doubled.restore({ ...saved, parked: [{ ...saved.parked[0], blocks: { ...saved.parked[0].blocks, [Object.keys(saved.parked[0].blocks)[0]]: { kind: 'session', ...s('c') } } }] });
    expect(doubled.parked).toHaveLength(0);

    // 老记录(没有收着的组)照样读得回
    const legacy = new ScreenLayoutStore();
    legacy.restore({ layout: saved.layout, blocks: saved.blocks, focused: saved.focused });
    expect(sessionsOn(legacy)).toEqual(['c', 'd']);
    expect(legacy.joinedGroups).toEqual([{ members: [k('c'), k('d')], onScreen: true }]);
  });

  it('最近看过的会话:正看着 App 那块时,是之前看过的那块会话', () => {
    const screen = new ScreenLayoutStore();
    screen.show(s('a'));
    screen.showBeside(s('b'));
    screen.placeAt({ kind: 'app', tabKind: 'x.clock' }, screen.blockOfSession('b')!, 'right');
    screen.focus(screen.blockOfSession('a')!);
    screen.focus(screen.blockOfApp('x.clock')!);
    expect(screen.focusedSession).toBeUndefined();
    expect(screen.recentSession?.sessionId).toBe('a');
  });
});

describe('每个入口记着上次停在哪一屏(fe-continuity A16)', () => {
  const chat = (chatId: string) => ({ kind: 'chat' as const, chatId });
  const chatsOn = (screen: ScreenLayoutStore) => screen.order.map((blockId) => screen.blocks.get(blockId)).map((block) => (block?.kind === 'chat' ? block.chatId : block?.kind === 'session' ? block.sessionId : block?.kind));

  it('群里点开的私聊(资料卡「发消息」)整屏换掉群;切到别的群再切回来 = 回到那个私聊', () => {
    const screen = new ScreenLayoutStore();
    screen.show(chat('g1'));
    screen.withinEntry(() => screen.show(chat('dm')));
    expect(chatsOn(screen)).toEqual(['dm']);
    screen.show(chat('g2'));
    expect(chatsOn(screen)).toEqual(['g2']);
    screen.show(chat('g1'));
    expect(chatsOn(screen), 'g1 comes back to where it was left').toEqual(['dm']);
    expect(screen.entry).toBe(contentKey(chat('g1')));
  });

  it('内层侧栏点开的智能体会话也一样:切走再点群,回到那条会话', () => {
    const screen = new ScreenLayoutStore();
    screen.show(chat('g1'));
    screen.withinEntry(() => screen.show(s('agent')));
    screen.show(chat('g2'));
    screen.show(chat('g1'));
    expect(chatsOn(screen)).toEqual(['agent']);
  });

  it('群里摆开的几个智能体收起来后,其中一个没了:剩下的仍在那个群下,点群整组回来', () => {
    const screen = new ScreenLayoutStore();
    screen.show(chat('g1'));
    screen.withinEntry(() => screen.show(s('a')));
    screen.withinEntry(() => screen.showBeside(s('b')));
    screen.withinEntry(() => screen.showBeside(s('c')));
    screen.show(chat('g2'));
    screen.forgetSession('a');
    expect(screen.parked[0]?.entry, 'the remaining split keeps its group').toBe(contentKey(chat('g1')));
    screen.show(chat('g1'));
    expect(chatsOn(screen)).toEqual(['b', 'c']);
  });

  it('同时在这屏和一个收起来的组里(从别的群加进来):它没了,两处都放掉', () => {
    const screen = new ScreenLayoutStore();
    screen.show(s('x'));
    screen.showBeside(s('a'));
    // The state reached when an agent of another group joins this screen: its own group's split, parked, still holds it.
    const elsewhere = new ScreenLayoutStore();
    elsewhere.show(s('a'));
    elsewhere.showBeside(s('b'));
    elsewhere.showBeside(s('c'));
    elsewhere.show(s('z'));
    screen.parked.push(JSON.parse(JSON.stringify(elsewhere.parked[0])));
    // Control: it is in both places.
    expect(sessionsOn(screen)).toEqual(['x', 'a']);
    expect(screen.parkedContents).toContainEqual({ kind: 'session', ...s('a') });
    screen.forgetSession('a');
    expect(sessionsOn(screen)).toEqual(['x']);
    expect(screen.parkedContents).not.toContainEqual({ kind: 'session', ...s('a') });
    screen.show(s('b'));
    expect(sessionsOn(screen)).toEqual(['b', 'c']);
  });

  it('回主群(群标题,或在这个群的屏里再点它那一行):回到群本身,记着的那一屏不要了', () => {
    const screen = new ScreenLayoutStore();
    screen.show(chat('g1'));
    screen.withinEntry(() => screen.show(chat('dm')));
    screen.show(chat('g1'));
    expect(chatsOn(screen), 'the row of the group you are inside = the group').toEqual(['g1']);
    screen.show(chat('g2'));
    screen.show(chat('g1'));
    expect(chatsOn(screen)).toEqual(['g1']);

    screen.withinEntry(() => screen.show(chat('dm')));
    screen.showRoot(chat('g1'));
    expect(chatsOn(screen)).toEqual(['g1']);
    screen.show(chat('g2'));
    screen.show(chat('g1'));
    expect(chatsOn(screen), 'after going back to the group, switching away and back shows the group').toEqual(['g1']);
  });

  it('从左边列表点的那一行就是它自己的入口:群 → 列表里的私聊 → 群 = 群', () => {
    const screen = new ScreenLayoutStore();
    screen.show(chat('g1'));
    screen.show(chat('dm'));
    screen.show(chat('g1'));
    expect(chatsOn(screen)).toEqual(['g1']);
    screen.show(chat('dm'));
    expect(chatsOn(screen)).toEqual(['dm']);
  });

  it('记着的那一屏不是一组:左边列表不把它们并在一处;存下来再读回照旧记着', () => {
    const screen = new ScreenLayoutStore();
    screen.show(chat('g1'));
    screen.withinEntry(() => screen.show(chat('dm')));
    screen.show(chat('g2'));
    expect(screen.joinedGroups).toEqual([]);
    const again = new ScreenLayoutStore();
    again.restore(screen.snapshot!);
    again.show(chat('g1'));
    expect(chatsOn(again)).toEqual(['dm']);
  });

  it('话题的入口永远是它的群:群里进话题、从别处(通知、链接)开话题,切走再点群都回到那个话题;话题没了回主群', () => {
    const screen = new ScreenLayoutStore();
    const g1 = contentKey(chat('g1'));
    screen.show(chat('g1'));
    screen.openUnder(g1, () => screen.show(chat('t1')));
    screen.show(chat('dm'));
    screen.show(chat('g1'));
    expect(chatsOn(screen), 'back to the topic it was left on').toEqual(['t1']);
    expect(screen.entry).toBe(g1);
    screen.show(chat('g1'));
    expect(chatsOn(screen), 'the group row while inside its topic = the group itself').toEqual(['g1']);

    screen.show(chat('dm'));
    screen.openUnder(g1, () => screen.show(chat('t2')));
    expect(screen.entry, 'a topic opened from elsewhere still stands under its group').toBe(g1);
    screen.show(chat('dm'));
    screen.show(chat('g1'));
    expect(chatsOn(screen)).toEqual(['t2']);

    screen.show(chat('dm'));
    screen.openUnder(g1, () => screen.show(chat('t2')));
    expect(chatsOn(screen), 'reopening it brings back the screen kept under its group').toEqual(['t2']);
    expect(screen.parkedContents).toEqual([]);

    screen.show(chat('dm'));
    screen.forgetContent(chat('t2'));
    screen.show(chat('g1'));
    expect(chatsOn(screen), 'its topic is gone: the group itself').toEqual(['g1']);
  });

  it('读回的旧摆法(没记入口)里只有一块:那一块就是入口', () => {
    const before = new ScreenLayoutStore();
    before.show(chat('g1'));
    const { entry: _entry, ...saved } = before.snapshot!;
    const screen = new ScreenLayoutStore();
    screen.restore(saved);
    expect(screen.entry).toBeNull();
    screen.show(chat('g1'));
    screen.withinEntry(() => screen.show(chat('dm')));
    screen.show(chat('g2'));
    screen.show(chat('g1'));
    expect(chatsOn(screen)).toEqual(['dm']);
  });
});
