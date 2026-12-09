import { describe, expect, it } from 'vitest'
import { searchComposerEmoji } from '@gugu/core/shared/ui/stickerExpressions'

describe('native Unicode emoji search', () => {
  it('finds exact human Unicode aliases without changing ordinary names or widening mood', () => {
    expect(searchComposerEmoji('通过')).toEqual(['✅'])
    expect(searchComposerEmoji('不通过')).toEqual(['❌'])
    expect(searchComposerEmoji('松一口气')).toEqual(['😅'])
    expect(searchComposerEmoji('松一口气', 'work')).toEqual([])
    expect(searchComposerEmoji('　ＯＫ ')).toEqual(['👌'])
    expect(searchComposerEmoji('　ＯＫ ', 'mood')).toEqual([])
    expect(searchComposerEmoji('跑过')).toEqual([])
    expect(searchComposerEmoji('the build finally passed')).toEqual([])
    expect(searchComposerEmoji('✅')).toEqual(['✅'])
    expect(searchComposerEmoji('完成')).toEqual(['✅'])
    expect(searchComposerEmoji('phew')).toEqual(['😅'])
    expect(searchComposerEmoji('　 ')).toHaveLength(30)
  })

  it('decides between names and aliases within the currently visible Unicode set', () => {
    expect(searchComposerEmoji('喜欢')).toEqual(['😍'])
    expect(searchComposerEmoji('喜欢', undefined, new Set(['❤️']))).toEqual(['❤️'])
    expect(searchComposerEmoji('喜欢', undefined, new Set(['❤️', '😍']))).toEqual(['😍'])
    expect(searchComposerEmoji('喜欢', 'work', new Set(['❤️']))).toEqual([])
    expect(searchComposerEmoji('喜欢', undefined, new Set())).toEqual([])
  })
})
