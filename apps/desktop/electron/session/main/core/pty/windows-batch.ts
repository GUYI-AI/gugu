const isAscii = (text: string) => /^[\x20-\x7e]*$/.test(text);

/**
 * 批处理里「设环境、跑程序」那几行(`run` 是带着 `%*` 的程序那一行),路径里的 `%` 由调用方先写成 `%%`。
 * 批处理按控制台的 OEM 代码页(中文 936、英文 437)读:UTF-8 写的非 ASCII 路径读出来是乱码,「系统找不到指定的路径」
 * (Windows 实测)⇒ 有非 ASCII(中文用户名、装在中文目录里、Beta 的数据目录)就临时切到 UTF-8 读那几行,跑完切回去。
 * 批处理会等 GUI 子系统的程序跑完,退出码随最后一条命令带回。
 *
 * 程序那一行 ❌ 接着写收尾(`& …`):参数里引号不成对时,`%*` 后面的整段都会被吞进引号、当成参数交给程序(Windows 实测)。
 * 代价:程序跑着时脚本被换成内容不同的一份(只在路径变了时;内容一样不重写),程序一回来 cmd 会从老偏移接着读新文件。
 */
export function batchLinesInUtf8(setup: readonly string[], run: string): string[] {
  if ([...setup, run].every(isAscii)) return [...setup, run];
  return [
    `for /f "tokens=2 delims=:." %%c in ('"%SystemRoot%\\System32\\chcp.com"') do set "gugu_cp=%%c"`,
    '"%SystemRoot%\\System32\\chcp.com" 65001 >nul',
    ...setup,
    run,
    'set gugu_rc=%ERRORLEVEL%',
    '"%SystemRoot%\\System32\\chcp.com" %gugu_cp% >nul',
    'exit /b %gugu_rc%',
  ];
}
