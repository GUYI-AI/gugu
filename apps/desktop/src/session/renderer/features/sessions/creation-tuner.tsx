import { dockEasing, previewDock } from './creation-composer-motion';
import { useLayoutEffect, useRef, useState } from 'react';
import './creation-tuner.css';

const groups = [
  ['整体布局', [
    ['width', '整体宽度', 480, 1100, 610, 10], ['offset', '上下位置', -160, 160, -42, 2],
    ['identityGap', '头像与名字', 0, 48, 7], ['gap', '名字与设置', 0, 64, 32], ['space', '设置与输入框', 0, 64, 20],
  ]],
  ['头像', [
    ['size', '头像大小', 48, 148, 84, 2], ['ring', '外圈留白', 0, 16, 4], ['outline', '外圈粗细', 0, 4, 1],
  ]],
  ['名字', [
    ['font', '字号', 16, 40, 24], ['weight', '字重', 400, 900, 600, 100], ['fill', '底色浓度', 0, 18, 0], ['nameRadius', '圆角', 0, 32, 16],
  ]],
  ['设置表单', [
    ['buttonHeight', '行高', 36, 52, 41], ['buttonGap', '分组间距', 6, 24, 15], ['buttonRadius', '悬停圆角', 0, 18, 9],
    ['border', '分隔线浓度', 0, 40, 10], ['icon', '图标大小', 10, 22, 15], ['buttonPad', '左右留白', 6, 24, 12],
  ]],
  ['输入框', [
    ['box', '最大宽度', 360, 1100, 570, 10], ['height', '编辑区高度', 44, 166, 46, 2], ['radius', '圆角', 0, 38, 24],
    ['shadow', '阴影浓度', 0, 25, 5], ['pad', '文字边距', 10, 40, 18], ['tools', '工具栏边距', 6, 26, 12],
  ]],
  ['下移动画', [['duration', '时长', 0, 900, 900, 10]]],
] as const;
const curves = [dockEasing, 'ease-in-out', 'ease-out', 'linear'];
const fields = groups.flatMap(([, rows]) => [...rows]);
type Values = Record<string, number>;
const defaults: Values = Object.fromEntries(fields.map(([key,,, ,value]) => [key, value]));
const storageKey = 'gugu.dev.creation-design.v1';
type Design = { values: Values; curve: number };
type Slots = Record<string, Design>;
function readSlots(): Slots {
  try { return JSON.parse(localStorage.getItem(storageKey) || '{}') ?? {}; }
  catch { return {}; }
}

export default function CreationTuner() {
  const panel = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(() => localStorage.getItem(storageKey + '.hidden') !== '1');
  const [values, setValues] = useState(defaults);
  const [curve, setCurve] = useState(0);
  const [slots, setSlots] = useState(readSlots);
  const [active, setActive] = useState('A');
  const [note, setNote] = useState('');
  const [manual, setManual] = useState('');
  const current = { values, curve };
  const root = () => panel.current?.closest<HTMLElement>('section[data-testid="new-agent-creation"]');
  useLayoutEffect(() => {
    const page = root();
    if (!page) return;
    page.dataset.creationTuner = open ? 'open' : 'closed';
    const style = page.style;
    for (const [key, value] of Object.entries(values)) {
      const unit = ['border', 'shadow', 'fill'].includes(key) ? '%' : ['weight', 'duration'].includes(key) ? '' : 'px';
      style.setProperty('--t-' + key, value + unit);
    }
    style.setProperty('--t-curve', curves[curve]);
    return () => {
      for (const key of Object.keys(values)) style.removeProperty('--t-' + key);
      delete page.dataset.creationTuner;
      style.removeProperty('--t-curve');
    };
  }, [values, curve, open]);
  function adjust(key: string, value: number) {
    setValues(current => {
      const next = { ...current, [key]: value };
      if (key === 'width') next.box = value;
      if (key === 'box') next.width = Math.max(current.width, value);
      return next;
    });
    setNote('正在预览 · 尚未保存');
    setManual('');
  }
  function restore(design: Design) {
    setValues({ ...defaults, ...design.values });
    setCurve(design.curve);
    setManual('');
  }
  function save() {
    const next = { ...slots, [active]: current };
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
      setSlots(next);
      setNote('已保存到本机 · ' + active);
    } catch { setNote('保存失败，请复制参数'); }
  }
  async function copy() {
    const data = JSON.stringify({ ...current, easing: curves[curve] }, null, 2);
    try { await navigator.clipboard.writeText(data); setNote('已复制设计参数'); setManual(''); }
    catch { setManual(data); setNote('请选中下方参数复制'); }
  }
  function replay() {
    const page = root();
    const bar = page?.querySelector<HTMLElement>('[data-slot="composer-bar"]');
    if (!page || !bar) return;
    previewDock(bar, page, { duration: values.duration, easing: curves[curve] });
  }
  return <aside ref={panel} className="creation-tuner" data-open={open} onKeyDown={e => e.stopPropagation()}>
    <header>
      {open && <strong>创建页调节</strong>}
      <button type="button" onClick={() => {
        localStorage.setItem(storageKey + '.hidden', open ? '1' : '0');
        setOpen(!open);
      }}>{open ? '隐藏' : '调节设计'}</button>
    </header>
    {open && <>
      <nav>
        {['A', 'B', 'C'].map(key => <button key={key} type="button" aria-pressed={active === key} onClick={() => {
          setActive(key);
          if (slots[key]) restore(slots[key]);
          setNote(slots[key] ? '已载入方案 ' + key : '空槽位，保留当前设计');
        }}>{key}{slots[key] ? ' ·' : ''}</button>)}
        <button type="button" onClick={save}>保存到 {active}</button>
      </nav>
      <small role="status">{note || '选槽位后保存，点击已存方案可载入'}</small>
      <div className="tuner-scroll">
        {groups.map(([group, rows], i) => <details key={group} open={i === 0 || i === 4}>
          <summary>{group}</summary>
          {rows.map(row => {
            const [key, title, min, max] = row;
            const step = row.length > 5 ? row[5] : 1;
            return <label key={key} title="双击恢复默认值" onDoubleClick={() => adjust(key, defaults[key])}>
              {title}
              <input aria-label={title} type="range" min={min} max={max} step={step} value={values[key]}
                onChange={event => adjust(key, event.target.valueAsNumber)} />
              <output>{values[key]}{['fill', 'border', 'shadow'].includes(key) ? '%' : key === 'duration' ? 'ms' : ''}</output>
            </label>;
          })}
          {i === 4 && <small>加宽输入框时，整体宽度自动跟随</small>}
          {i === 5 && <div className="tuner-actions">
            <select aria-label="速度曲线" value={curve} onChange={e => { setCurve(Number(e.target.value)); setNote('正在预览 · 尚未保存'); }}>
              {['柔和启停', '缓入缓出', '平缓减速', '匀速'].map((name, j) => <option key={name} value={j}>{name}</option>)}
            </select>
            <button type="button" onClick={replay}>预览下移</button>
          </div>}
        </details>)}
        {manual && <textarea aria-label="设计参数" value={manual} readOnly onFocus={e => e.target.select()} />}
      </div>
      <footer>
        <button type="button" onClick={() => { restore({ values: defaults, curve: 0 }); setNote('已重置 · 已存方案保留'); }}>重置</button>
        <button type="button" onClick={copy}>复制设计参数</button>
      </footer>
    </>}
  </aside>;
}
