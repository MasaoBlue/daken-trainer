import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";

interface ModeOption<T extends string> {
  id: T;
  name: string;
  desc: string;
}

interface ModeSelectProps<T extends string> {
  options: ReadonlyArray<ModeOption<T>>;
  value: T;
  onChange: (value: T) => void;
}

// モード選択。モード固有カードの一番上に置き、カードの見出しを兼ねる。
// - 高さはモード数に関係なく一定 (モードが増えても左カラムが伸びない)
// - 一段明るいグレーの面で、下の設定とは別物の「切り替える場所」だと分かるようにする (青は使わない)
// - 押すと全モードの名前と説明が一覧で開く
export function ModeSelect<T extends string>({ options, value, onChange }: ModeSelectProps<T>) {
  const current = options.find(o => o.id === value);
  return (
    <Select value={value} onValueChange={(v) => onChange(v as T)}>
      <SelectTrigger
        className={[
          // カード上辺の角丸 (rounded-lg の内側) に合わせる
          "relative h-auto select-none items-start rounded-none rounded-t-[7px] border-0 px-2 py-1.5 text-left",
          "bg-[hsl(0_0%_20%)] text-white hover:bg-[hsl(0_0%_24%)] shadow-none",
          "focus:ring-inset focus:ring-offset-0 focus:ring-white/70",
          // 開閉の矢印は名前の行の右端に重ねる (説明文の幅を削らないため)
          "[&>span]:line-clamp-none [&>span]:w-full [&>svg]:absolute [&>svg]:right-2 [&>svg]:top-2 [&>svg]:opacity-90",
        ].join(" ")}
      >
        <SelectValue>
          <span className="flex flex-col gap-px">
            <span className="pr-5 text-[15px] font-bold">{current?.name}</span>
            <span className="text-xs leading-snug opacity-90">{current?.desc}</span>
          </span>
        </SelectValue>
      </SelectTrigger>
      <SelectContent align="start" className="w-[200px]">
        {options.map(o => (
          <SelectItem key={o.id} value={o.id} className="items-start py-1.5 [&>span:first-child]:top-2">
            <span className="flex flex-col gap-px">
              <span className="text-sm font-bold">{o.name}</span>
              <span className="text-xs text-muted-foreground">{o.desc}</span>
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
