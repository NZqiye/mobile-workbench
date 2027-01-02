import { categoryImage } from "../../lib/ledger";
import { bundledAssetUrl } from "../../lib/bundled-assets";

export function CategoryIcon({ name }) {
  return <img width="36" height="36" alt="" src={bundledAssetUrl(categoryImage(name))} />;
}

const paths = {
  退格: "M9 5h13v14H9l-7-7Zm3 4 6 6m0-6-6 6",
  标记: "M5 21V4q3-2 7 0t7 0v10q-3 2-7 0t-7 0",
  筛选: "M3 7h4m5 0h9M3 17h9m5 0h4M12 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Zm5 10a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Z",
  选中: "m5 12 4 4 10-10",
  关闭: "m5 5 14 14M19 5 5 19",
  加: "M5 12h14M12 5v14",
  左: "m15 5-7 7 7 7",
  右: "m9 5 7 7-7 7",
  账本: "M5 5a2 2 0 0 1 2-2h12v18H7a2 2 0 0 1-2-2Zm0 14q0-2 2-2h12M9 8h6m-6 4h4",
};

export default function LedgerIcon({ name, size = 22 }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}
