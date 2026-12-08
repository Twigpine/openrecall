import { describe, expect, test } from 'bun:test'
import { tokenize, tokenizeAll } from '../src/mcp/relevance.ts'
import { makeTools } from '../src/mcp/tools.ts'
import { StubClient } from './stub-client.ts'

// Each question must find the source and expose its answer on the first read.
// Neutral ASCII keys keep file names from supplying the requested words.
const cases = [
  {
    query: 'デプロイ前の確認手順',
    note: '会議の議事録を共有しました。\n\nデプロイ前の確認手順は、青いチェック表を使います。',
    answer: '青いチェック表',
  },
  { query: '交付流程', note: '办公室明天开放。\n\n新的交付流程要求两人复核。', answer: '两人复核' },
  {
    query: 'резервная копия',
    note: 'Заметки встречи.\n\nРезервная копия хранится в Казани.',
    answer: 'Казани',
  },
  {
    query: 'مراجعة النشر',
    note: 'جدول الاجتماعات.\n\nمراجعة النشر تبدأ يوم الخميس.',
    answer: 'الخميس',
  },
  { query: 'การสำรองข้อมูล', note: 'รายงานการประชุม\n\nการสำรองข้อมูลเริ่มตอนเที่ยงคืน', answer: 'เที่ยงคืน' },
  {
    query: 'café'.normalize('NFD'),
    note: '## Accueil\nLe café ouvre à sept heures.',
    answer: 'sept heures',
  },
]

describe('multilingual first-response recall', () => {
  const client = new StubClient()
  client.entries = Object.fromEntries(cases.map(({ note }, i) => [`note-${i}.md`, note]))
  Object.assign(client.entries, {
    'meeting-ja.md': '会議前の確認手順は、参加者に連絡することです。',
    'meeting-zh.md': '会议流程由主持人决定。',
    'meeting-ru.md': 'Копия повестки хранится у секретаря.',
    'meeting-ar.md': 'مراجعة الميزانية تبدأ يوم السبت.',
    'meeting-th.md': 'การประชุมเริ่มตอนเช้า',
    'word-fr.md': 'Le cafard se cache sous la table.',
  })
  const tools = makeTools(client, 'user:fixture')

  for (const [i, { query, answer }] of cases.entries()) {
    test(query, async () => {
      const result = await tools.recall(query, undefined, 1)
      expect(result.isError).toBeUndefined()
      expect(result.text).toContain(`### note-${i}.md\n`)
      expect(result.text).toContain(answer)
    })
  }

  test.each(['望遠鏡', 'астероид', 'بركان'])('absent term %s returns no hit', async query => {
    const result = await tools.recall(query)
    expect(result.isError).toBeUndefined()
    expect(result.text).not.toContain('### ')
    expect(result.text).toContain('entries searched')
  })

  test('code identifiers stay searchable beside unspaced prose', () => {
    for (const term of ['src/mcp.ts', 'getconfig']) {
      expect(tokenize('配置src/mcp.ts之后调用getConfig')).toContain(term)
    }
    expect(tokenize('src/資料集.ts')).toContain('src/資料集.ts')
  })

  test('both tokenizers agree on equivalent accent spellings and retain the accent', () => {
    for (const tokens of [tokenize, tokenizeAll]) {
      expect(tokens('茶')).toEqual(['茶'])
      expect(tokens('français')).toEqual(['français'])
      expect(tokens('café')).toEqual(['café'])
      expect(tokens('cafe\u0301')).toEqual(tokens('café'))
      expect(tokens('cafe')).not.toEqual(tokens('café'))
    }
  })
})
