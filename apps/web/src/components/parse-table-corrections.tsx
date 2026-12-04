import type { ParseTableCorrection } from '@/lib/api';

export function ParseTableCorrections({
  corrections,
  selected,
  onChange,
  disabled,
}: {
  corrections: ParseTableCorrection[];
  selected: string[];
  onChange: (ids: string[]) => void;
  disabled: boolean;
}) {
  if (!corrections.length) return null;

  return (
    <fieldset className="my-3 space-y-2" disabled={disabled}>
      <legend className="font-medium">对照原件确认表格修正</legend>
      {corrections.map((item) => (
        <label key={item.id} className="block rounded border p-2">
          <input
            type="checkbox"
            checked={selected.includes(item.id)}
            onChange={(event) =>
              onChange(
                event.target.checked
                  ? [...selected, item.id]
                  : selected.filter((id) => id !== item.id),
              )
            }
          />{' '}
          第 {item.pages.join('、')} 页 ·{' '}
          {item.kind === 'merged-title'
            ? `将「${item.after[0]}」恢复为跨整表的标题单元格`
            : '将断行合并为同一条数据'}
          {item.kind === 'split-row' && (
            <span className="ml-5 block">
              {item.before.map((row, index) => (
                <span className="block whitespace-pre-wrap" key={index}>
                  第 {item.pages[index]} 页 · {row.join(' | ')}
                </span>
              ))}
              <span className="block whitespace-pre-wrap">
                合并后 · {item.after.join(' | ')}
              </span>
            </span>
          )}
        </label>
      ))}
    </fieldset>
  );
}
