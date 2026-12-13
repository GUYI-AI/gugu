// Why folder rules do not parse, in Chinese. The database says it in one English sentence (what agents and logs read);
// each key here is one of its sentences as the database writes it, `%s` where it fills something in. `{0}` is what it
// filled in, as written; `{t0}` the kind of value it named. A sentence that is not here is shown as the database said it.
const KINDS_ZH = { string: '文字', int: '数字', bool: '条件', 'list<string>': '文字列表', 'list<int>': '数字列表' }

export const RULES_MESSAGES_ZH = {
  'expected a block: match "/path/**" { deny ... }': '这里应该是 match 开头的一段，比如 match "/合同/**" { deny delete }。',
  'expected a statement: deny <operations> [if <condition> | unless <condition>] [: "message"]': '这里应该是 deny 开头的一行。上面的 match 是不是少了 }？',
  'this block is not closed with }': '这段 match 没有用 } 收尾。',
  'expected an operation: create, rename, move or delete': '这里应该写操作：create（新建）、rename（改名）、move（移动）或 delete（删除）。',
  'write (changing content) is not enforced yet; the operations are create, rename, move and delete': '还不能限制 write（改内容）。可以写的操作是 create、rename、move 和 delete。',
  'after : comes the message people see, a string of at most 200 characters': '冒号后面写给人看的提示，用引号括起来，最多 200 个字符。',
  'folder rules are at most 16 KB of text': '规则全文最多 16 KB。',
  'folder rules have at most 32 match blocks': '规则里最多 32 段 match。',
  'folder rules have at most 64 statements': '规则里最多 64 行 deny。',

  'a match path starts with /, as in "/contracts/**"': 'match 的路径要以 / 开头，比如 "/合同/**"。',
  'a match path is at most 16 folders deep': 'match 的路径最多 16 层文件夹。',
  'a match path has no empty segment; "/**" is the whole folder, "/a/*" what is directly in /a': 'match 的路径里不能有空的一段。"/**" 是整个文件夹，"/a/*" 是直接放在 /a 里的东西。',
  '** is the last segment of a match path': '** 只能放在 match 路径的最后一段。',
  '* stands for one whole segment; to match inside a name use a condition, as in name.matches(r"\\.pdf$")': '* 只能单独占路径的一段。要按名字的一部分来匹配，请写条件，比如 name.matches(r"\\.pdf$")。',

  'this string is not closed on its line': '这段文字的引号没有在本行内关上。',
  'unexpected character %s': '这里不能出现字符 {0}。',
  'unknown escape \\%s in a string; for a regular expression write a raw string, r"..."': '引号里不认识 \\{0} 这种写法。写正则请用 r"..."，里面的 \\ 不用再转义。',
  'this number is too large': '这个数字太大了。',

  'expected a value, found %s': '这里应该是一个值，写的却是 {0}。',
  'the rules end where a value was expected': '规则写到这里就结束了，后面还缺一个值。',
  'expected )': '这里少了一个 )。',
  'expected ) (a method takes one argument)': '这里少了一个 )。方法的括号里只写一个值。',
  'expected a name after .': '点 . 后面要跟一个名字。',
  'expected , or ] in a list': '列表里这里应该是 , 或 ]。',
  'a list holds string or number literals, as in ["owner", "admin"]': '列表里只能直接写文字或数字，比如 ["owner", "admin"]。',
  'a list holds strings or numbers, not both': '一个列表里要么全是文字，要么全是数字，不能混着写。',
  'a condition nests at most 16 levels': '条件最多套 16 层。',
  'a condition has at most 64 parts': '这个条件太长了，最多 64 个部分。',
  'a condition is true or false; this one is a %s': '条件的结果得是「是」或「否」，这里写的是{t0}。',

  '%s is not a variable; there are name, path, ext, kind, size, old.name, old.path, actor.id, actor.kind, actor.role, actor.is_creator': '没有 {0} 这个变量。可以用的有 name、path、ext、kind、size、old.name、old.path、actor.id、actor.kind、actor.role、actor.is_creator。',
  '.%s is not a field here': '这里没有 .{0} 这个字段。',
  '.%s() is not a method here; there are matches, startsWith, endsWith, contains and size': '没有 .{0}() 这个方法。可以用的有 matches、startsWith、endsWith、contains 和 size。',
  '.%s() is a method of strings, not of a %s': '.{0}() 只能用在文字上，不能用在{t1}上。',
  '.size() takes no argument': '.size() 的括号里不用写东西。',
  '.%s() takes one argument': '.{0}() 的括号里要写一个值。',
  '.%s() takes a string, not a %s': '.{0}() 的括号里要写文字，这里是{t1}。',
  '.matches() takes a regular expression written out as a string': '.matches() 的括号里要直接写出正则，比如 r"\\.pdf$"。',
  '! takes a condition, not a %s': '! 后面要跟一个条件，这里是{t0}。',
  '%s joins two conditions, not a %s and a %s': '{0} 连接的是两个条件，这里是{t1}和{t2}。',
  '%s compares two values of one kind, not a %s and a %s': '{0} 两边得是同一类的值，这里是{t1}和{t2}。',
  '%s compares two numbers, not a %s and a %s': '{0} 只能比较两个数字，这里是{t1}和{t2}。',
  'in looks for a value in a list of its kind, not a %s in a %s': 'in 是在列表里找同一类的值，这里是在{t1}里找{t0}。',

  'a regular expression is at most 256 characters': '一条正则最多 256 个字符。',
  'a regular expression cannot start with a repetition': '正则不能以 * + ? 这类重复符号开头。',
  'a regular expression cannot end with \\': '正则不能以 \\ 结尾。',
  'regular expressions here do not have \\%s (no back-references, word boundaries or Unicode classes)': '这里的正则不支持 \\{0}（不支持反向引用、单词边界和 Unicode 字符类）。',
  'regular expressions here do not have [:classes:]; write the characters, as in [A-Za-z]': '这里的正则不支持 [:alpha:] 这类写法，请直接写字符，比如 [A-Za-z]。',
  'regular expressions here have plain groups and (?:...) only (no look-around or named groups); (?i) goes at the very start': '这里的正则只支持普通括号和 (?:...)，不支持前后查找和命名分组；(?i) 只能写在最开头。',
  'write a literal { as \\{ in a regular expression': '正则里要表示 { 这个字符本身，请写成 \\{。',
  'a counted repetition {m,n} goes up to 64, with m <= n': '正则里的 {m,n} 最多写到 64，而且 m 不能比 n 大。',
  'the counted repetitions of one regular expression multiply to at most 1000': '一条正则里各处的重复次数相乘，最多 1000。',
  'not a regular expression: %s': '这不是一条能用的正则：{0}',
}

const SENTENCES = Object.entries(RULES_MESSAGES_ZH).map(([said, zh]) => [
  new RegExp(`^${said.split('%s').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('([\\s\\S]+?)')}$`), zh])

/** The database's sentence in Chinese; null when it is not one of the sentences above. */
export function rulesMessageZh(message) {
  for (const [said, zh] of SENTENCES) {
    const found = said.exec(message)
    if (found) return zh.replace(/\{(t?)(\d)\}/g, (_, kind, at) => (kind ? KINDS_ZH[found[Number(at) + 1]] ?? found[Number(at) + 1] : found[Number(at) + 1]))
  }
  return null
}
