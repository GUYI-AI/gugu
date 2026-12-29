import { mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const activity = 'app.gugu.chat.MainActivity'
const launcher = `<intent-filter>
            <action android:name="android.intent.action.MAIN" />
            <category android:name="android.intent.category.LAUNCHER" />
        </intent-filter>`

function alias(id: string, icon: string): string {
  return `<activity-alias android:name="app.gugu.chat.launcher.Icon_${id}"
        android:targetActivity="${activity}" android:exported="true" android:enabled="${id === 'default'}"
        android:label="@string/title_activity_main" android:icon="@mipmap/${icon}" android:roundIcon="@mipmap/${icon}_round">
        ${launcher}
    </activity-alias>`
}

// @@@launcher-upgrade - No channels means the original MainActivity owns the launcher again.
// A previous installation can only have disabled aliases, never that activity.
function manifest(ids: string[]): string {
  const entries = ids.length === 0
    ? [`<activity android:name="${activity}">${launcher}</activity>`]
    : [
        // Declare the target first even when this overlay takes precedence in the merged manifest.
        `<activity android:name="${activity}" />`,
        alias('default', 'ic_launcher'),
        ...ids.map(id => alias(id, `gugu_channel_${id}`)),
        `<receiver android:name="app.gugu.chat.LauncherUpgradeReceiver" android:exported="false">
        <intent-filter><action android:name="android.intent.action.MY_PACKAGE_REPLACED" /></intent-filter>
    </receiver>`,
      ]
  return `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
  <application>
    ${entries.join('\n    ')}
  </application>
</manifest>
`
}

async function render(input: string, name: string, res: string) {
  const { default: sharp } = await import('sharp')
  const source = sharp(input)
  const { width, height, format, hasAlpha } = await source.metadata()
  if (format !== 'png' || width !== 1024 || height !== 1024 || (hasAlpha && !(await source.stats()).isOpaque)) {
    throw new Error(`Expected an opaque 1024 × 1024 PNG for ${name}`)
  }
  const legacy = source.clone().resize(192, 192)
  await legacy.clone().png().toFile(path.join(res, 'mipmap-xxxhdpi', `${name}.png`))
  const disc = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="192" height="192"><circle cx="96" cy="96" r="96"/></svg>')
  await legacy.composite([{ input: disc, blend: 'dest-in' }]).png().toFile(path.join(res, 'mipmap-xxxhdpi', `${name}_round.png`))

  // Match the stock 68dp artwork within a 108dp adaptive layer. Extend the opaque edge under the mask.
  await source.resize(272, 272).extend({ top: 80, left: 80, right: 80, bottom: 80, extendWith: 'copy' })
    .png().toFile(path.join(res, 'drawable-xxxhdpi', `${name}.png`))
  const xml = `<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@android:color/black"/>
    <foreground android:drawable="@drawable/${name}"/>
</adaptive-icon>
`
  for (const suffix of ['', '_round']) {
    await writeFile(path.join(res, 'mipmap-anydpi-v26', `${name}${suffix}.xml`), xml)
  }
}

export async function prepareAndroidApplicationIcons(root: string, output: string, res: string): Promise<void> {
  const { icons } = JSON.parse(await readFile(path.join(root, 'apps/desktop/shared/application-icons.json'), 'utf8'))
  if (!Array.isArray(icons)) throw new Error('Expected an application icon list')
  const ids = new Set<string>()
  for (const entry of icons) {
    const id = entry?.id
    if (typeof id !== 'string' || !/^[a-z][a-z0-9]{0,31}$/.test(id) || id === 'auto' || id === 'default' || ids.has(id)) {
      throw new Error('Invalid or duplicate application icon id')
    }
    ids.add(id)
  }

  // The same build directory can be used for a smaller or empty catalog next time.
  for (const folder of ['mipmap-xxxhdpi', 'mipmap-anydpi-v26', 'drawable-xxxhdpi']) {
    const directory = path.join(res, folder)
    await mkdir(directory, { recursive: true })
    for (const file of await readdir(directory)) {
      if (/^gugu_channel_[a-z][a-z0-9]{0,31}(_round)?\.(xml|png)$/.test(file)) await unlink(path.join(directory, file))
    }
  }
  for (const id of ids) {
    await render(path.join(root, '.local/application-icons', `${id}.png`), `gugu_channel_${id}`, res)
  }
  await mkdir(path.dirname(output), { recursive: true })
  await writeFile(output, manifest([...ids]))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [output, res] = process.argv.slice(2)
  if (!output || !res) throw new Error('Expected the Android manifest and resource outputs')
  await prepareAndroidApplicationIcons(fileURLToPath(new URL('../..', import.meta.url)), output, res)
}
