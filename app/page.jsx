"use client";

import { upcomingSubscriptions, phoneFeeProjection } from "../lib/subscriptions";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { thiingsIconByKey, thiingsIconCategories, thiingsIconLabels } from "../lib/thiings-icons";
import TravelBoard from "./components/travel-board";
import Ledger from "./components/ledger";
import { ledgerCategory, validLedgerEntry } from "../lib/ledger";
import WorkbenchSelect, { SelectChevron } from "./components/workbench-select";
import AnniversaryIconPicker from "./components/anniversary-icon-picker";
import VoiceQuickRecord from "./components/voice-quick-record";
import FoodPhoto from "./components/food-photo";
import AccountPanel from "./components/account-panel";
import TraktConnectionPanel from "./components/trakt-connection-panel";
import { waitForTraktRetry } from "../lib/trakt-client";
import MediaPoster from "./components/media-poster";
import RecentWatch from "./components/recent-watch";
import CinemaTicketHall from "./components/cinema-ticket-hall";
import AppUpdatePanel from "./components/app-update-panel";
import WatchEpisodeList from "./components/watch-episode-list";
import WhaleCompanion from "./components/whale-companion";
import MobileNavigation from "./components/mobile-navigation";
import CategoryRail from "./components/category-rail";
import RecordRow from "./components/record-row";
import BookShelf from "./components/book-shelf";
import { bundledAssetUrl } from "../lib/bundled-assets";
import NativeNotificationPanel from "./components/native-notification-panel";
import { decodeSyncPayload, encodeSyncPayload, watchSyncDecodedLimit, watchSyncEncoding } from "../lib/watch-sync-codec";
import { nativeReminderTasks, nativeReminderSchedule, nativeSupportsHabitReminders } from "../lib/native-reminders";
import { fundNotificationSnapshot } from "../lib/fund-notification-snapshot";
import { widgetSnapshot } from "../lib/native-widgets";
import { activeAccountId, activeAccountStorageKey, accountStorageKey, selectAccountStorage } from "../lib/account-storage";
import { applyAssetOrder, normalizeAssetOrder, mergeAssetOrder, reorderAssetIds } from "../lib/asset-order";
import { assetStats, assetUsageDays } from "../lib/asset-stats";
import { parseEpisodeList, watchEntriesForDate } from "../lib/watch-schedule";
import watchDetailStyles from "./components/watch-detail.module.css";
import watchCalendarStyles from "./components/watch-calendar.module.css";
import { seriesWatchProgress } from "../lib/watch-progress";
import { encodeMarkdownBackup, decodeMarkdownBackup } from "../lib/markdown-backup";
import { mergeTraktWatchHistory, mergeWatchImport, mergeWatchSourceFields, reconcileWatchProgress } from "../lib/watch-import";
import { findExactTmdbMatch } from "../lib/tmdb-match";
import { planQuickRecordChanges, undoQuickRecordChanges } from "../lib/workbench-records";
import { anniversaryIcon, anniversaryIcons } from "../lib/anniversary-icons";
import { anniversaryProgress } from "../lib/anniversary-progress";
import { anniversaryMessage } from "../lib/anniversary-messages";
import { anniversaryDates, anniversaryRepeat as getAnniversaryRepeat, isOfficialHolidayRecord, isPaydayAnniversary, isRecurringAnniversary } from "../lib/anniversary-dates";
import { archive2026HolidayRecords, isAnniversaryArchived } from "../lib/anniversary-archive";
import { restoreDefaultChineseHolidays, withDefaultChineseHolidays } from "../lib/china-holidays";
import { recentWatchedMedia } from "../lib/recent-watch-media";
import { WeeklyChart, MealBreakdown } from "./components/statistics-charts";
import StockPriceChart from "./components/stock-price-chart";
import DragHandleIcon from "./components/drag-handle-icon";
import "./components/stock-lists.css";
import "./components/android-app.css";
import "./components/mobile-watch.css";
import "./components/mobile-surface.css";
import "./components/visual-alignment.css";
import useAppMotion from "./components/use-app-motion";
import "./components/app-motion.css";
import "./components/workbench-polish.css";
import "./components/readability.css";
import "./components/glass-surfaces.css";
import "./components/android-mobile.css";

function hasChineseText(value) {
  return /[㐀-鿿]/.test(String(value || ""));
}

function mediaTitle(item) {
  const localized = item?.titleZh || "";
  const original = item?.originalTitle || item?.title || "";
  return hasChineseText(localized) ? localized : original || localized || "未命名";
}

function visibleMediaTags(tags = []) {
  return (tags || []).filter((tag) => !/^sci[\s-]*fi(?:\s*&\s*fantasy)?$/i.test(String(tag).trim()));
}

function mediaDescription(item) {
  return item?.summaryZh || item?.reviewZh || item?.summary || item?.overview || item?.review || "暂无简介";
}

const animeTitleHints = ["凡人修仙传", "择日飞升", "斗罗大陆", "斗破苍穹", "吞噬星空", "完美世界", "仙逆", "牧神记", "遮天", "灵笼", "画江湖", "狐妖小红娘", "一人之下", "雾山五行", "全职高手", "龙族"];

function inferMediaCategory(item) {
  const explicit = item?.category;
  if (["movie", "variety", "anime"].includes(explicit)) return explicit;
  const text = [item?.titleZh, item?.title, item?.originalTitle, item?.type, item?.review, item?.summary, item?.overview, ...(Array.isArray(item?.tags) ? item.tags : [])].filter(Boolean).join(" ").toLowerCase();
  if (item?.type === "动漫" || animeTitleHints.some((title) => text.includes(title.toLowerCase())) || /动漫|动画|国漫|番剧|anime|animation|donghua/.test(text)) return "anime";
  if (item?.type === "综艺" || /综艺|真人秀|脱口秀|talk show|reality|variety/.test(text)) return "variety";
  if (tmdbMediaType(item) === "movie" || item?.type === "电影") return "movie";
  return "tv";
}

function mediaTypeLabel(item) {
  return { movie: "电影", tv: "电视剧", variety: "综艺", anime: "动漫" }[inferMediaCategory(item)] || "电视剧";
}

function normalizeTvmazeRecommendation(item) {
  const title = item?.title || item?.titleZh || "";
  if (!title || !item?.tmdbId) return null;
  const showType = String(item?.showType || "").toLowerCase();
  if (showType === "documentary") return null;
  const category = showType === "animation"
    ? "anime"
    : ["reality", "variety", "talk show", "game show", "panel", "award show"].includes(showType)
      ? "variety"
      : "tv";
  const airDate = item?.airdate || "";
  return {
    id: `tvmaze-${item.id || title}-${item.season || ""}-${item.number || ""}`,
    title: item.title || title,
    titleZh: item.titleZh || "",
    originalTitle: item.title || title,
    allowOriginalTitle: true,
    type: category === "anime" ? "动漫" : category === "variety" ? "综艺" : "电视剧",
    category,
    originCountry: item.originCountry || "",
    platform: item.platformZh || item.platform || "TVMaze",
    source: "TVMaze",
    sourceLabel: "TVMaze",
    year: airDate.slice(0, 4),
    airDate,
    nextAirDate: airDate,
    tmdbId: item.tmdbId || "",
    tmdbMediaType: "tv",
    posterUrl: item.posterUrl || "",
    backdropUrl: item.backdropUrl || "",
    tvmazeId: item.tvmazeId || "",
    review: item.summaryZh || (item.number ? `第${item.number}集 · TVMaze 实时排期` : "TVMaze 实时排期"),
    summary: item.summaryZh || (item.number ? `第${item.number}集 · TVMaze 实时排期` : "TVMaze 实时排期"),
    summaryZh: item.summaryZh || "",
  };
}

function isPreferredVarietyCountry(item) {
  const countries = Array.isArray(item?.originCountry) ? item.originCountry : [item?.originCountry || ""];
  return countries.some((country) => country === "CN" || country === "KR");
}

function mergeRecommendationItems(primary = [], secondary = []) {
  const seen = new Set();
  return [...primary, ...secondary].filter((item) => {
    const key = recommendationItemKey(item);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function mergeRecommendationSources(baseSections = [], mediaData, animeData) {
  const sections = baseSections.map((section) => ({ ...section, items: Array.isArray(section.items) ? [...section.items] : [] }));
  const replaceSectionItems = (id, items) => {
    if (!items.length) return;
    const section = sections.find((entry) => entry.id === id);
    if (section) section.items = mergeRecommendationItems(items, section.items);
  };

  const days = Array.isArray(mediaData?.days) ? mediaData.days : [];
  const liveItems = (days[0]?.items || []).map(normalizeTvmazeRecommendation).filter(Boolean);
  const upcomingItems = days.slice(1).flatMap((day) => day.items || []).map(normalizeTvmazeRecommendation).filter(Boolean);
  replaceSectionItems("tvHot", liveItems.filter((item) => item.category === "tv"));
  replaceSectionItems("tvUpcoming", upcomingItems.filter((item) => item.category === "tv"));
  replaceSectionItems("varietyHot", liveItems.filter((item) => item.category === "variety" && isPreferredVarietyCountry(item)));
  replaceSectionItems("varietyUpcoming", upcomingItems.filter((item) => item.category === "variety" && isPreferredVarietyCountry(item)));

  for (const section of Array.isArray(animeData?.sections) ? animeData.sections : []) {
    const items = Array.isArray(section.items) ? section.items.filter((item) => item?.title) : [];
    const existing = sections.find((entry) => entry.id === section.id);
    if (existing) {
      Object.assign(existing, section, { items: [...items] });
    } else {
      sections.push({ ...section, items: [...items] });
    }
  }
  return sections;
}
const statePage = "app_state";
const pages = [
  { id: "today", name: "今日速看", icon: "home" },
  { id: "notes", name: "想法笔记", icon: "notes" },
  { id: "consultations", name: "观影记录", icon: "chat" },
  { id: "market", name: "股市行情", icon: "trend" },
  { id: "diet", name: "饮食记录", icon: "food" },
  { id: "news", name: "热榜时讯", icon: "news" },
  { id: "plans", name: "每日安排", icon: "checklist" },
  { id: "assets", name: "资产记录", icon: "diamond" },
  { id: "ledger", name: "日常记账", icon: "wallet" },
  { id: "exercise", name: "运动记录", icon: "exercise" },
  { id: "life", name: "星光计划", icon: "life" },
  { id: "bookShelf", name: "七夜书屋", icon: "books" },
  { id: "settings", name: "设置", icon: "settings" },
];
const pageNames = Object.fromEntries(pages.map((page) => [page.id, page.name]));
pageNames.record = "快捷记录";
const pageDescriptions = {
  notes: "随手记下灵感，也给思绪留个归处",
  today: "把今天要紧的事，放在一眼看得到的地方",
  life: "把心愿写成目标，让每一步都有方向",
  plans: "安排今日待办，让计划一步步落地",
  market: "跟踪关注的行情，留下自己的判断",
  diet: "记下每餐与饮水，看见饮食的日常变化",
  news: "汇集热门话题，了解正在发生的事",
  consultations: "收藏想看的故事，记住每一次观影",
  assets: "理清物品与订阅，也收好每段旅行",
  ledger: "按月查看收支，单独跟踪 AI支出",
  exercise: "记录每次运动，看见坚持积累的变化",
  settings: "管理账号与提醒，让数据安心留存",
  record: "说一句或写几笔，把当下及时记下来",
  bookShelf: "收好想读的书，接着上次的故事往下读",
};
const defaultPetSupplies = { bone: 0, water: 0, toy: 0, stick: 0, gift: 0, cat: 0, happiness: 0 };
const petSupplyItems = [
  { id: "bone", label: "吃零食", preview: "snack", action: "鲸鱼娘拆开零食包，开心地吃起来。" },
  { id: "water", label: "伸懒腰", preview: "stretch", action: "鲸鱼娘伸了个懒腰，陪你放松一下肩膀。" },
  { id: "toy", label: "开心跃动", preview: "happy", action: "鲸鱼娘开心地跃起来，为你的努力加油。" },
  { id: "stick", label: "挥挥手", preview: "wave", action: "鲸鱼娘挥挥手，和你打个招呼。" },
  { id: "gift", label: "拆礼物", preview: "gift", action: "鲸鱼娘拆开礼物盒，看看里面的惊喜。" },
  { id: "cat", label: "吃早餐", preview: "meal", action: "鲸鱼娘坐下来吃饭，陪你好好吃一餐。" },
];
const ponyThemes = [
  { id: "rmb", name: "赤焰", note: "红金烈焰", primary: "#8f1d2c", accent: "#f0c56a", asset: "/pony/lamb-chiyan.webp" },
  { id: "gold", name: "暮金", note: "黑金琥珀", primary: "#b7791f", accent: "#f7d77a", asset: "/pony/lamb-mujin.webp" },
  { id: "ink", name: "紫曜", note: "深紫玫瑰", primary: "#5b2a86", accent: "#f0a6ca", asset: "/pony/lamb-ziyao.webp" },
  { id: "jade", name: "青瓷", note: "青绿瓷釉", primary: "#0e7c72", accent: "#f2c86b", asset: "/pony/lamb-qingci.webp" },
  { id: "blue", name: "星蓝", note: "深空极光", primary: "#2563eb", accent: "#c084fc", asset: "/pony/lamb-xinglan.webp" },
  { id: "pine", name: "森岚", note: "雾森松绿", primary: "#1f7a4d", accent: "#e8b85c", asset: "/pony/lamb-senlan.webp" },
  { id: "bw", name: "黑白", note: "极简黑白", primary: "#18181b", accent: "#f4f4f5", asset: "/pony/lamb-heibai.webp" },
  { id: "moon", name: "月白", note: "雾蓝月光", primary: "#496b82", accent: "#b9d3dc", asset: "/pony/lamb-yuebai.webp" },
];
const noteTypes = [
  { value: "life", label: "生活" },
  { value: "food", label: "饮食" },
  { value: "treehole", label: "树洞" },
  { value: "review", label: "复盘" },
  { value: "idea", label: "灵感" },
];
const consultationStatuses = ["想看的剧", "正在看", "看过的剧", "暂停/弃剧"];
const anniversaryTypes = [
  { id: "countdown", label: "倒计时", note: "未来值得期待的日子", icon: "thiings:alarm-clock" },
  { id: "recurring", label: "周期提醒", note: "每周、每月或每季度重复", icon: "thiings:alarm-clock" },
  { id: "memory", label: "纪念日", note: "每年值得纪念的日子", icon: "thiings:ring" },
  { id: "birthday", label: "生日", note: "重要的人的生日", icon: "thiings:cake" },
  { id: "festival", label: "节日", note: "仪式感的节日", icon: "thiings:party-popper" },
];
const legacyDefaultAssets = "SGE_AU9999,s_sh000001,s_sz399001,sh600519,sz300750";
const stockDefaultAssets = "sh600584,sh603629,sh688507";
const defaultAssets = "hf_GC,sh603629,sh688507";
const defaultFundCodes = "161725,003096,110011";
const indexTrackerItems = [
  {
    id: "gold",
    name: "黄金",
    tone: "gold",
    marketSymbol: "hf_GC",
    highAbove: 4300,
    midAbove: 3900,
    metrics: [
      ["观察口径", "COMEX 黄金期货"],
      ["原记录", "沪金主连 925 元/克附近"],
    ],
    highNote: "高位震荡，短期波动放大，适合观察而不是追高。",
    midNote: "处在中位偏高区间，关注实际利率和美元指数变化。",
    lowNote: "回到相对低位，可重新评估长期配置价值。",
    source: "新浪财经、原手动记录",
  },
  {
    id: "nasdaq100",
    name: "纳斯达克100",
    tone: "blue",
    marketSymbol: "gb_ndx",
    highAbove: 28500,
    midAbove: 24500,
    metrics: [
      ["估值口径", "原记录 PE-TTM 约 30.1"],
      ["历史分位", "原记录近 10 年约 64%"],
    ],
    highNote: "高估值区间波动放大，长期看科技方向，短期避免追涨。",
    midNote: "估值进入中位区间，可结合盈利增速和回撤幅度分批观察。",
    lowNote: "接近低位区间，适合重点观察科技资产配置机会。",
    source: "新浪财经、原手动估值记录",
  },
  {
    id: "dividend-low-vol",
    name: "红利低波",
    tone: "green",
    fundCode: "515100",
    highAbove: 1.55,
    midAbove: 1.35,
    metrics: [
      ["跟踪代理", "红利低波100ETF"],
      ["PE估值分位", "23%（近10年偏低）"],
    ],
    highNote: "代理基金价格偏高，但估值仍需结合股息率和利率环境判断。",
    midNote: "处在可观察区间，适合按底仓思路分批，不宜一次性打满。",
    lowNote: "估值偏低，股息率有吸引力，适合作为防御仓长期持有。",
    source: "天天基金、原手动估值记录",
  },
  {
    id: "sp500-qdii",
    name: "标普500跟踪摩根",
    tone: "purple",
    marketSymbol: "gb_inx",
    fundCode: "513500",
    highAbove: 7700,
    midAbove: 6900,
    metrics: [
      ["底层标的", "标普500"],
      ["原记录", "场内溢价约 4%-7%"],
    ],
    highNote: "指数和溢价都偏高时暂缓追高，等溢价收窄或限购放松再考虑。",
    midNote: "指数处在中位偏高，适合观察汇率、溢价和申购限制。",
    lowNote: "回撤后更适合分批观察，但仍要检查 QDII 溢价和限购。",
    source: "新浪财经、天天基金、原手动记录",
  },
];
const marketSymbolNames = {
  hf_GC: "COMEX黄金",
  sh600584: "长电科技",
  sh603629: "利通电子",
  sh688507: "索辰科技",
};
const syncedCollections = ["notes", "plans", "consultations", "dietRecords", "anniversaries", "habits", "fundPortfolio", "indexTrackerItems", "watchCheckins", "cinemaTickets", "assetRecords", "subscriptionRecords", "travelRecords", "exerciseRecords", "weightRecords", "lifeGoals", "bookShelf"];
const marketCacheVersion = 5;
const fundCacheVersion = 2;
const indexTrackerCacheVersion = 2;
const marketRefreshInterval = 60 * 60 * 1000;
const defaultWaterTarget = 2000;
const cupSize = 250;
const foodCalories = [
  ["鸡蛋", 70],
  ["牛奶", 150],
  ["豆浆", 120],
  ["酸奶", 120],
  ["米饭", 230],
  ["粥", 120],
  ["面条", 350],
  ["馒头", 220],
  ["包子", 220],
  ["面包", 180],
  ["吐司", 90],
  ["油条", 250],
  ["饺子", 420],
  ["鸡胸肉", 180],
  ["牛肉", 250],
  ["猪肉", 300],
  ["鱼", 180],
  ["虾", 120],
  ["豆腐", 120],
  ["青菜", 60],
  ["西兰花", 70],
  ["土豆", 160],
  ["玉米", 180],
  ["香蕉", 100],
  ["苹果", 80],
  ["橙子", 70],
  ["咖啡", 20],
  ["奶茶", 350],
];

function WorkbenchIcon({ name, className = "ui-icon" }) {
  const icons = {
    home: (
      <>
        <path d="M3.5 10.8 12 4l8.5 6.8" />
        <path d="M5.5 10.5V20h13v-9.5" />
        <path d="M9.5 20v-6h5v6" />
      </>
    ),
    checklist: (
      <>
        <path d="M9 7h11" />
        <path d="M9 12h11" />
        <path d="M9 17h11" />
        <path d="m4 7 1.2 1.2L7 5.8" />
        <path d="m4 12 1.2 1.2L7 10.8" />
        <path d="m4 17 1.2 1.2L7 15.8" />
      </>
    ),
    note: (
      <>
        <path d="M6 4h9l3 3v13H6z" />
        <path d="M15 4v4h4" />
        <path d="M9 12h6" />
        <path d="M9 16h4" />
      </>
    ),
    chat: (
      <>
        <path d="M5 5h14v10H9l-4 4z" />
        <path d="M9 9h6" />
        <path d="M9 12h4" />
      </>
    ),
    diamond: (
      <>
        <path d="M2.7 10.3a2.41 2.41 0 0 0 0 3.41l7.59 7.59a2.41 2.41 0 0 0 3.41 0l7.59-7.59a2.41 2.41 0 0 0 0-3.41l-7.59-7.59a2.41 2.41 0 0 0-3.41 0z" />
        <path d="M12 2v20" />
        <path d="M2.7 10.3 12 12l9.3-1.7" />
        <path d="m12 12 4.3 8.2" />
        <path d="m12 12-4.3 8.2" />
      </>
    ),
    trend: (
      <>
        <path d="M4 18h16" />
        <path d="M6 15l4-5 3 3 5-7" />
        <path d="M15 6h3v3" />
      </>
    ),
    food: (
      <>
        <path d="M6 3v7" />
        <path d="M9 3v7" />
        <path d="M4.5 10h6" />
        <path d="M7.5 10v11" />
        <path d="M16 3c2 1.7 3 4.1 3 7.2V21" />
        <path d="M16 3v18" />
      </>
    ),
    wear: (
      <>
        <path d="M9 4l3 2 3-2 4 3-2.2 3.2V20H7.2V10.2L5 7z" />
        <path d="M10 5.2c.5 1 1.2 1.5 2 1.5s1.5-.5 2-1.5" />
        <path d="M7.2 10.2 9 11.5" />
        <path d="M16.8 10.2 15 11.5" />
      </>
    ),
    news: (
      <>
        <path d="M5 5h11v14H5z" />
        <path d="M16 8h3v10a1 1 0 0 1-1 1h-2z" />
        <path d="M8 9h5" />
        <path d="M8 12h5" />
        <path d="M8 15h3" />
      </>
    ),
    calendar: (
      <>
        <path d="M5 6h14v14H5z" />
        <path d="M8 3v5" />
        <path d="M16 3v5" />
        <path d="M5 10h14" />
        <path d="M8.5 14h2" />
        <path d="M13.5 14h2" />
        <path d="M8.5 17h2" />
      </>
    ),
    settings: (
      <>
        <path d="M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z" />
        <path d="M19 12a7 7 0 0 0-.1-1.1l2-1.5-2-3.4-2.4 1a7 7 0 0 0-1.9-1.1L14.2 3h-4.4l-.4 2.9A7 7 0 0 0 7.5 7l-2.4-1-2 3.4 2 1.5A7 7 0 0 0 5 12c0 .4 0 .8.1 1.1l-2 1.5 2 3.4 2.4-1a7 7 0 0 0 1.9 1.1l.4 2.9h4.4l.4-2.9a7 7 0 0 0 1.9-1.1l2.4 1 2-3.4-2-1.5c.1-.3.1-.7.1-1.1z" />
      </>
    ),
    spark: (
      <>
        <path d="M12 3l1.7 5.2L19 10l-5.3 1.8L12 17l-1.7-5.2L5 10l5.3-1.8z" />
        <path d="M18 15l.8 2.2L21 18l-2.2.8L18 21l-.8-2.2L15 18l2.2-.8z" />
      </>
    ),
  };

  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
      {icons[name] || icons.spark}
    </svg>
  );
}

function MotionIcon({ name, tone = "default" }) {
  const icons = {
    quote: (
      <>
        <path className="motion-icon-main" d="M7 5h10a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H8l-4 3v-4.5A3 3 0 0 1 2 14.7V8a3 3 0 0 1 3-3z" />
        <path className="motion-icon-light" d="M7.2 10.2h3.4v2.9H8.8c.1 1 .7 1.6 1.7 2v1.4c-2.2-.5-3.3-1.8-3.3-4zm6 0h3.4v2.9h-1.8c.1 1 .7 1.6 1.7 2v1.4c-2.2-.5-3.3-1.8-3.3-4z" />
        <circle className="motion-icon-pulse" cx="18" cy="7" r="2" />
      </>
    ),
    search: (
      <>
        <circle className="motion-icon-main" cx="10.5" cy="10.5" r="6.5" />
        <path className="motion-icon-light" d="M15.2 15.2 21 21" />
        <circle className="motion-icon-pulse" cx="10.5" cy="10.5" r="2" />
      </>
    ),
    sync: (
      <>
        <path className="motion-icon-main" d="M6.5 8.5A7 7 0 0 1 18 6l1.5 1.5" />
        <path className="motion-icon-main" d="M17.5 15.5A7 7 0 0 1 6 18l-1.5-1.5" />
        <path className="motion-icon-light" d="M19.5 3.8v3.7H15.8" />
        <path className="motion-icon-light" d="M4.5 20.2v-3.7h3.7" />
      </>
    ),
    movie: (
      <>
        <rect className="motion-icon-main" x="4" y="5" width="16" height="14" rx="3" />
        <path className="motion-icon-light" d="M8 5v14M16 5v14M4 9h16M4 15h16" />
        <circle className="motion-icon-pulse" cx="12" cy="12" r="2.2" />
      </>
    ),
    tv: (
      <>
        <rect className="motion-icon-main" x="4" y="6" width="16" height="12" rx="2.6" />
        <path className="motion-icon-light" d="M9 21h6M12 18v3M9 3l3 3 3-3" />
        <path className="motion-icon-pulse" d="M8 10h8v4H8z" />
      </>
    ),
    flame: (
      <>
        <path className="motion-icon-main" d="M12.2 3c1.8 3.1-.4 4.6 1.4 6.4 1.2-1 1.5-2.5 1.3-4 3.4 2.2 5 5.2 5 8.3 0 4.4-3.2 7.3-7.8 7.3S4.1 18 4.1 13.8c0-3.5 2.2-5.7 4.4-7.5.1 2.3.9 3.4 2.1 4.3C10.1 8.1 10.2 5.7 12.2 3z" />
        <path className="motion-icon-light" d="M12 12c1.4 1.6 2.4 2.8 2.4 4.2 0 1.5-1 2.8-2.4 2.8s-2.4-1.3-2.4-2.8c0-1.4 1-2.6 2.4-4.2z" />
      </>
    ),
    screen: (
      <>
        <rect className="motion-icon-main" x="3.8" y="6" width="16.4" height="11" rx="2.4" />
        <path className="motion-icon-light" d="M9 10.2v2.6l2.4-1.3zM15 10.2v2.6l-2.4-1.3zM8 21h8" />
        <circle className="motion-icon-pulse" cx="18" cy="8" r="1.5" />
      </>
    ),
    music: (
      <>
        <path className="motion-icon-main" d="M15 4v12.2a3.2 3.2 0 1 1-2-3V7l7-1.6v8.8a3.2 3.2 0 1 1-2-3V4z" />
        <path className="motion-icon-light" d="M15 7 20 5.8" />
      </>
    ),
    news: (
      <>
        <path className="motion-icon-main" d="M5 4h11a2 2 0 0 1 2 2v14H6a3 3 0 0 1-3-3V6a2 2 0 0 1 2-2z" />
        <path className="motion-icon-light" d="M8 8h6v3H8zM8 13h7M8 16h5" />
        <circle className="motion-icon-pulse" cx="18" cy="7" r="2" />
      </>
    ),
    book: (
      <>
        <path className="motion-icon-main" d="M5 4h6a3 3 0 0 1 3 3v13a3 3 0 0 0-3-2H5z" />
        <path className="motion-icon-main" d="M19 4h-5a3 3 0 0 0-3 3v13a3 3 0 0 1 3-2h5z" />
        <path className="motion-icon-light" d="M8 8h3M8 11h3M16 8h1.5M16 11h1.5" />
      </>
    ),
    scroll: (
      <>
        <path className="motion-icon-main" d="M7 5a3 3 0 0 1 3-3h8v15a4 4 0 0 1-4 4H6a3 3 0 0 0 1-2.2z" />
        <path className="motion-icon-light" d="M10 7h5M10 11h5M10 15h3" />
        <path className="motion-icon-pulse" d="M6 21a3 3 0 0 1 0-6h3v3.8A2.2 2.2 0 0 1 6.8 21z" />
      </>
    ),
  };

  return (
    <svg className={`motion-icon motion-icon-${name} tone-${tone}`} viewBox="0 0 24 24" aria-hidden="true">
      {icons[name] || icons.news}
    </svg>
  );
}

function weatherMotionType(code) {
  if (code == null) return "unknown";
  const value = Number(code);
  if (value === 0) return "sun";
  if ([1, 2].includes(value)) return "partly";
  if (value === 3) return "cloud";
  if ([45, 48].includes(value)) return "fog";
  if ([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82].includes(value)) return "rain";
  if ([71, 73, 75, 77, 85, 86].includes(value)) return "snow";
  if ([95, 96, 99].includes(value)) return "storm";
  return "unknown";
}

function WeatherMotionIcon({ code }) {
  const type = weatherMotionType(code);
  const cloud = (
    <path className="weather-cloud" d="M9 21h14a5 5 0 0 0 .1-10 7 7 0 0 0-13.3-1.6A5.8 5.8 0 0 0 9 21Z" />
  );

  return (
    <svg className={`weather-motion-icon weather-${type}`} viewBox="0 0 32 32" aria-hidden="true">
      {["sun", "partly"].includes(type) && (
        <g transform={type === "sun" ? "translate(3 4)" : undefined}>
          <circle className="weather-sun-core" cx="13" cy="12" r="5" />
          <path className="weather-sun-rays" d="M13 2v4M13 18v4M3 12h4M19 12h4M5.9 4.9l2.8 2.8M17.3 16.3l2.8 2.8M20.1 4.9l-2.8 2.8M8.7 16.3l-2.8 2.8" />
        </g>
      )}
      {["partly", "cloud", "rain", "snow", "storm", "fog"].includes(type) && cloud}
      {type === "rain" && (
        <g className="weather-drops">
          <path d="m11 24-1 3" />
          <path d="m17 24-1 4" />
          <path d="m23 24-1 3" />
        </g>
      )}
      {type === "snow" && (
        <g className="weather-snow">
          <circle cx="10" cy="23" r="1" />
          <circle cx="16" cy="25" r="1" />
          <circle cx="22" cy="23" r="1" />
        </g>
      )}
      {type === "storm" && <path className="weather-bolt" d="M17 18h5l-4 5h3l-7 7 2-7h-3z" />}
      {type === "fog" && (
        <g className="weather-fog-lines">
          <path d="M7 21h18" />
          <path d="M5 25h17" />
        </g>
      )}
      {type === "unknown" && <path className="weather-fog-lines" d="M10 16h12" />}
    </svg>
  );
}

function SolidNavIcon({ name }) {
  const icons = {
    home: (
      <>
        <path d="M4 11.2 12 4l8 7.2v8.4a1.4 1.4 0 0 1-1.4 1.4h-4.1v-5.8h-5V21H5.4A1.4 1.4 0 0 1 4 19.6z" />
        <path d="M2.8 11.3a1 1 0 0 0 1.4.1L12 4.5l7.8 6.9a1 1 0 1 0 1.4-1.5l-8.6-7.6a1 1 0 0 0-1.3 0L2.7 9.9a1 1 0 0 0 .1 1.4z" />
      </>
    ),
    checklist: (
      <>
        <rect x="6" y="3" width="14" height="18" rx="2.2" />
        <rect x="4" y="6" width="4" height="2" rx="1" />
        <rect x="4" y="11" width="4" height="2" rx="1" />
        <rect x="4" y="16" width="4" height="2" rx="1" />
        <path d="M10 7.1h7v1.8h-7zM10 12.1h7v1.8h-7zM10 17.1h5v1.8h-5z" fill="#fff" opacity=".82" />
      </>
    ),
    note: (
      <>
        <path d="M6 3h8.7L19 7.3V19a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" />
        <path d="M14 3.3V8h4.7" fill="#fff" opacity=".72" />
        <path d="M8 12h8v1.8H8zM8 16h6v1.8H8z" fill="#fff" opacity=".82" />
      </>
    ),
    chat: (
      <>
        <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v7A2.5 2.5 0 0 1 17.5 15H10l-5.2 4.4c-.7.6-1.8.1-1.8-.8V5.5z" />
        <path d="M8 7.4h8v1.7H8zM8 11h5.8v1.7H8z" fill="#fff" opacity=".82" />
      </>
    ),
    trend: (
      <>
        <path d="M4 19.5A1.5 1.5 0 0 1 5.5 18h13a1.5 1.5 0 0 1 0 3h-13A1.5 1.5 0 0 1 4 19.5z" />
        <path d="M5.2 14.7a1.4 1.4 0 0 1 .2-2l4-3.5a1.4 1.4 0 0 1 1.8 0l2.3 2 4.7-6a1.4 1.4 0 1 1 2.2 1.7l-5.6 7.2a1.4 1.4 0 0 1-2 .2l-2.4-2.1-3.4 3a1.4 1.4 0 0 1-1.8-.5z" />
      </>
    ),
    calendar: (
      <>
        <rect x="4" y="5" width="16" height="16" rx="2.4" />
        <path d="M4 9h16v2H4zM8 3h2v4H8zM14 3h2v4h-2z" fill="#fff" opacity=".75" />
        <path d="M8 13h3v3H8zM13 13h3v3h-3z" fill="#fff" opacity=".85" />
      </>
    ),
    settings: (
      <>
        <path d="M10.6 2h2.8l.6 2.4c.6.2 1.1.4 1.6.7l2.2-1.2 2 2.4-1.5 2c.2.5.3 1.1.4 1.7l2.2 1v3l-2.3.9c-.1.6-.3 1.1-.6 1.6l1.2 2.2-2.4 2-2-1.5c-.5.2-1 .4-1.6.4L12.3 22H9.5L9 19.6c-.6-.2-1.1-.4-1.6-.7l-2.2 1.2-2-2.4 1.5-2c-.2-.5-.3-1.1-.4-1.7l-2.2-1v-3l2.3-.9c.1-.6.3-1.1.6-1.6L3.8 5.3l2.4-2 2 1.5c.5-.2 1-.4 1.6-.4z" />
        <circle cx="12" cy="12" r="3.2" fill="#fff" opacity=".86" />
      </>
    ),
  };

  return (
    <svg className="solid-nav-icon" viewBox="0 0 24 24" aria-hidden="true">
      {icons[name] || icons.home}
    </svg>
  );
}

const crewImgById = {
  home: "/crew/yinyan-transparent.png",
  life: "/crew/doflamingo.png",
  chat: "/crew/nami.png",
  trend: "/crew/usopp.png",
  food: "/crew/sanji.png",
  news: "/crew/chopper.png",
  checklist: "/crew/robin.png",
  notes: "/crew/kuma-transparent.png",
  diamond: "/crew/franky.png",
  wallet: "/crew/boa-transparent.png",
  settings: "/crew/jinbe.png",
  exercise: "/crew/zoro.png",
  books: "/crew/ace-transparent.png",
};

function CrewNavIcon({ name }) {
  return <img className="crew-nav-icon" src={bundledAssetUrl(crewImgById[name] || "/crew/zoro.png")} alt="" loading="lazy" />;
}

function PonyMark({ theme = "rmb", compact = false }) {
  const ponyAsset = ponyThemes.find((item) => item.id === theme)?.asset || ponyThemes[0].asset;
  return (
    <img className={`pony-mark ${compact ? "compact" : ""} theme-${theme}`} src={ponyAsset} alt="" aria-hidden="true" loading="lazy" />
  );
}

function CultivationAvatar() {
  return (
    <img className="cultivation-avatar" src={bundledAssetUrl("/crew/luffy.png")} alt="" loading="lazy" />
  );
}

function PonyThemePanel({ value, onChange }) {
  return (
    <section className="panel pony-theme-panel">
      <div className="panel-head">
        <div>
          <h2>主题小羊</h2>
          <p>选择一只小羊，切换主题配色</p>
        </div>
        <span className="tag">{ponyThemes.find((item) => item.id === value)?.name || "赤焰"}</span>
      </div>
      <div className="pony-theme-grid">
        {ponyThemes.map((theme) => (
          <button
            className={`pony-theme-card theme-${theme.id} ${value === theme.id ? "active" : ""}`}
            type="button"
            aria-pressed={value === theme.id}
            key={theme.id}
            onClick={() => onChange(theme.id)}
          >
            <PonyMark theme={theme.id} compact />
            <div className="pony-theme-copy">
              <strong>{theme.name}</strong>
              <small>{theme.note}</small>
            </div>
            <span className="pony-theme-swatches">
              <i style={{ background: theme.primary }} />
              <i style={{ background: theme.accent }} />
            </span>
            {value === theme.id && (
              <span className="pony-theme-status">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m5 12 4 4L19 6" /></svg>
                当前主题
              </span>
            )}
          </button>
        ))}
      </div>
    </section>
  );
}

function key(name) {
  return accountStorageKey(name);
}

function userKey(session, name) {
  return `${session.user.id}:${name}`;
}

function nowText(date = new Date()) {
  return `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function clockText(date = new Date()) {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}:${String(date.getSeconds()).padStart(2, "0")}`;
}

function todayKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function todayDisplay(date = new Date()) {
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 · ${["周日", "周一", "周二", "周三", "周四", "周五", "周六"][date.getDay()]}`;
}

function hasLiveClock(clock) {
  return Boolean(clock && clock !== "--:--" && clock !== "--:--:--");
}

function visibleTodayKey(clock) {
  return hasLiveClock(clock) ? todayKey() : "日期同步中";
}

function visibleTodayDisplay(clock) {
  return hasLiveClock(clock) ? todayDisplay() : "日期同步中";
}

function daysUntil(dateKey) {
  const today = new Date(todayKey());
  const target = new Date(dateKey);
  if (Number.isNaN(target.getTime())) return null;
  return Math.ceil((target - today) / (24 * 60 * 60 * 1000));
}

function anniversaryMeta(item) {
  const original = new Date(item.date);
  const today = new Date(todayKey());
  if (Number.isNaN(original.getTime())) return { elapsed: null, nextDays: null, nextDate: "" };
  const elapsed = Math.floor((today - original) / (24 * 60 * 60 * 1000));
  const dates = anniversaryDates(item, todayKey());
  const nextDate = dates.find((date) => date >= todayKey()) || dates.at(-1) || item.date;
  const nextDateValue = new Date(`${nextDate}T00:00:00`);
  const nextDays = Math.ceil((nextDateValue - today) / (24 * 60 * 60 * 1000));
  const elapsedYears = today.getFullYear() - original.getFullYear();
  const birthdayAge = nextDateValue.getFullYear() - original.getFullYear();
  const thisYearPassed = nextDays < 0;
  return { elapsed, nextDays, nextDate, elapsedYears, birthdayAge, thisYearPassed };
}

function anniversaryRepeatLabel(repeat) {
  return ({ once: "仅一次", weekly: "每周", monthly: "每月", quarterly: "每季度", annual: "每年" }[repeat] || "每年");
}

function formatAnniversaryProgress(item) {
  const meta = anniversaryMeta(item);
  const type = item.type || "memory";
  if (meta.elapsed === null || meta.nextDays === null) {
    return { meta, primary: "--", secondary: "--" };
  }
  if (isOfficialHolidayRecord(item)) {
    return { meta, primary: meta.nextDays === 0 ? "今天" : meta.nextDays > 0 ? `还有 ${meta.nextDays} 天` : "已结束", secondary: "" };
  }
  if (isRecurringAnniversary(item)) {
    return { meta, primary: meta.nextDays === 0 ? "今天提醒" : `下次提醒还有 ${meta.nextDays} 天`, secondary: "" };
  }
  if (type === "countdown") {
    if (meta.nextDays > 0) {
      return { meta, primary: `还有 ${meta.nextDays} 天`, secondary: "" };
    }
    if (meta.nextDays === 0) {
      return { meta, primary: "就是今天", secondary: "" };
    }
    return { meta, primary: `已过 ${Math.abs(meta.nextDays)} 天`, secondary: "" };
  }
  if (type === "birthday") {
    if (meta.thisYearPassed) {
      return { meta, primary: `${meta.elapsedYears} 岁生日`, secondary: "今年已过" };
    }
    if (meta.nextDays === 0) {
      return { meta, primary: "今天生日", secondary: `今年 ${meta.birthdayAge} 岁` };
    }
    return { meta, primary: `还有 ${meta.nextDays} 天`, secondary: `${meta.birthdayAge} 岁生日` };
  }
  if (meta.thisYearPassed) {
    return { meta, primary: `第 ${meta.elapsedYears} 周年`, secondary: "今年已过" };
  }
  if (meta.nextDays === 0) {
    const y = meta.elapsedYears + 1;
    return { meta, primary: `今天`, secondary: `第 ${y} 周年` };
  }
  return { meta, primary: `还有 ${meta.nextDays} 天`, secondary: `第 ${meta.elapsedYears + 1} 周年` };
}

function parseFoodCount(value) {
  if (!value) return 1;
  const normalized = { 一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 }[value];
  return normalized || Number(value) || 1;
}

function estimateMealCalories(title) {
  const text = title.trim();
  if (!text) return { calories: 0, matched: [] };
  const matched = foodCalories
    .filter(([name]) => text.includes(name))
    .map(([name, calories]) => {
      const countMatch = text.match(new RegExp(`([一两二三四五六七八九十\\d]+)\\s*(个|颗|杯|碗|份|根|片)?\\s*${name}|${name}\\s*([一两二三四五六七八九十\\d]+)\\s*(个|颗|杯|碗|份|根|片)?`));
      const count = parseFoodCount(countMatch?.[1] || countMatch?.[3]);
      return { name, count, calories: calories * count };
    });
  return {
    calories: matched.reduce((sum, item) => sum + item.calories, 0),
    matched,
  };
}

function readStorage(name, fallback) {
  if (typeof window === "undefined") return fallback;
  if (activeAccountId() === "test-workbench" && name === "indexTrackerItems") fallback = [];
  try {
    const stored = JSON.parse(localStorage.getItem(key(name)) || JSON.stringify(fallback));
    if (["consultations", "watchCheckins", "cinemaTickets"].includes(name) && stored?.storageEncoding === watchSyncEncoding && typeof stored.payload === "string") {
      return decodeSyncPayload(stored.payload);
    }
    return stored;
  } catch {
    return fallback;
  }
}

function PushSettings({ androidApp, session }) {
  const [status, setStatus] = useState("未开启");
  const [busy, setBusy] = useState(false);
  async function enablePush() {
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) { setStatus("当前浏览器不支持后台推送"); return; }
    setBusy(true);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") throw new Error("请允许通知权限");
      const registration = await navigator.serviceWorker.ready;
      const keyResponse = await fetch("/api/push/public-key");
      const keyData = await keyResponse.json();
      if (!keyResponse.ok) throw new Error(keyData.error || "推送服务未配置");
      const raw = atob(keyData.publicKey.replace(/-/g, "+").replace(/_/g, "/"));
      const applicationServerKey = Uint8Array.from(raw, (char) => char.charCodeAt(0));
      const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
      const response = await fetch("/api/push/subscribe", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ subscription: subscription.toJSON() }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "订阅保存失败");
      setStatus("已开启后台提醒");
    } catch (error) { setStatus(error.message || "开启失败"); }
    finally { setBusy(false); }
  }
  if (androidApp) return <NativeNotificationPanel />;
  return <section className="panel notification-settings"><div className="panel-head"><div><h2>消息提醒</h2><p>{status}</p></div><button className="chip-button" type="button" onClick={enablePush} disabled={busy || !session}>{busy ? "开启中…" : "开启提醒"}</button></div><p className="notification-description">浏览器仅提醒到期未完成待办，每天 10:00、15:00 检查（北京时间）。</p></section>;
}

function writeStorage(name, value) {
  const serialized = JSON.stringify(value);
  const storageKey = key(name);
  const compressible = ["consultations", "watchCheckins", "cinemaTickets"].includes(name);
  const compressed = () => {
    if (new Blob([serialized]).size > watchSyncDecodedLimit) throw new Error("观影记录超过本机缓存容量");
    return JSON.stringify({ storageEncoding: watchSyncEncoding, payload: encodeSyncPayload(value) });
  };
  if (compressible && serialized.length > 512 * 1024) {
    localStorage.setItem(storageKey, compressed());
    return;
  }
  try {
    localStorage.setItem(storageKey, serialized);
  } catch (error) {
    if (!compressible) throw error;
    localStorage.setItem(storageKey, compressed());
  }
}

function tryWriteStorage(name, value) {
  try {
    writeStorage(name, value);
    return true;
  } catch {
    return false;
  }
}

function readAssetRecords() {
  const current = readStorage("assetRecords", null);
  if (Array.isArray(current)) return current;
  const legacy = readStorage("assets", []);
  return Array.isArray(legacy) ? legacy : [];
}

function cloudAssetRecords(cloud) {
  if (Array.isArray(cloud.assetRecords)) return cloud.assetRecords;
  return Array.isArray(cloud.assets) ? cloud.assets : [];
}

function splitTags(value) {
  return String(value || "")
    .split(/[，,]/)
    .map((tag) => tag.trim())
    .filter(Boolean);
}

function noteTypeLabel(type) {
  return noteTypes.find((item) => item.value === type)?.label || "生活";
}

function weatherLabel(code) {
  if (code === 0) return "晴";
  if ([1, 2, 3].includes(code)) return "多云";
  if ([45, 48].includes(code)) return "有雾";
  if ([51, 53, 55, 56, 57].includes(code)) return "小雨";
  if ([61, 63, 65, 66, 67, 80, 81, 82].includes(code)) return "降雨";
  if ([71, 73, 75, 77, 85, 86].includes(code)) return "降雪";
  if ([95, 96, 99].includes(code)) return "雷雨";
  return "天气";
}

function getItemDate(item) {
  return item?.date || todayKey();
}

function toDateKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function weekdayText(date) {
  return ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][date.getDay()];
}

function mapItemsById(items, id, updater) {
  return items.map((item) => (item.id === id ? updater(item) : item));
}

function syncDeletedKey(name) {
  return `deletedIds:${name}`;
}

function itemUpdatedAt(item) {
  const value = Number(item?.updatedAt || 0);
  return Number.isFinite(value) ? value : 0;
}

function stampItem(item, updatedAt = Date.now()) {
  return { ...item, updatedAt };
}

function stampItems(items, updatedAt = Date.now()) {
  return (Array.isArray(items) ? items : []).map((item) => (
    item && typeof item === "object" ? { ...item, updatedAt: item.updatedAt || updatedAt } : item
  ));
}

function touchItems(items, updatedAt = Date.now()) {
  return (Array.isArray(items) ? items : []).map((item) => (
    item && typeof item === "object" ? { ...item, updatedAt } : item
  ));
}

function mergeById(localItems, cloudItems, preferCloudOnTie = false) {
  const merged = new Map();
  if (Array.isArray(cloudItems)) {
    cloudItems.forEach((item) => {
      const id = item.id || crypto.randomUUID();
      merged.set(id, { ...item, id });
    });
  }
  if (Array.isArray(localItems)) {
    localItems.forEach((item) => {
      const id = item.id || crypto.randomUUID();
      const current = merged.get(id);
      const localUpdatedAt = itemUpdatedAt(item);
      const currentUpdatedAt = itemUpdatedAt(current);
      if (!current || localUpdatedAt > currentUpdatedAt || (!preferCloudOnTie && localUpdatedAt === currentUpdatedAt)) {
        merged.set(id, { ...item, id });
      }
    });
  }
  return Array.from(merged.values());
}

function mergeConsultations(localItems, cloudItems, cloud) {
  const deletedIds = new Set(mergeDeletedIds("consultations", cloud));
  return dedupeConsultations([...mergeById(localItems, cloudItems), ...localItems, ...(Array.isArray(cloudItems) ? cloudItems : [])])
    .filter((item) => !deletedIds.has(item.id))
    .map((item) => ({ ...item, updatedAt: itemUpdatedAt(item) }));
}

function uniqueIds(items) {
  return Array.from(new Set((Array.isArray(items) ? items : []).filter(Boolean)));
}

function readDeletedIds(name) {
  return uniqueIds(readStorage(syncDeletedKey(name), []));
}

function writeDeletedIds(name, ids) {
  writeStorage(syncDeletedKey(name), uniqueIds(ids));
}

function mergeDeletedIds(name, cloud) {
  return uniqueIds([
    ...readDeletedIds(name),
    ...(Array.isArray(cloud?.[syncDeletedKey(name)]) ? cloud[syncDeletedKey(name)] : []),
  ]);
}

function mergeSyncedItems(name, localItems, cloudItems, cloud) {
  if (name === "consultations") return mergeConsultations(localItems, cloudItems, cloud);
  const deletedIds = new Set(mergeDeletedIds(name, cloud));
  if (name === "watchCheckins") {
    const raw = [...(Array.isArray(localItems) ? localItems : []), ...(Array.isArray(cloudItems) ? cloudItems : [])];
    const merged = mergeTraktWatchHistory(mergeById(localItems, cloudItems), raw).flatMap(record => {
      if (!deletedIds.has(record.id)) return [record];
      if (!record.traktHistory?.length) return [];
      if (record.traktHistory.some(event => event.excludedAt !== undefined)) return [record];
      const excludedAt = Date.now();
      return [{ ...record, manualEpisodes: [], manualWatched: false, traktHistory: record.traktHistory.map(event => ({ ...event, excluded: true, excludedAt })) }];
    });
    return mergeTraktWatchHistory(merged).map(item => ({ ...item, updatedAt: itemUpdatedAt(item) }));
  }
  const merged = mergeById(localItems, cloudItems, name === "assetRecords")
    .filter((item) => !deletedIds.has(item.id))
    .map((item) => ({ ...item, updatedAt: itemUpdatedAt(item) }));
  return merged;
}

function normalizePetSupplies(value) {
  return Object.fromEntries(Object.keys(defaultPetSupplies).map((name) => [
    name,
    Math.max(0, Number(value?.[name] || 0)),
  ]));
}

function mergePetRewardHistory(cloudHistory) {
  return {
    ...readStorage("petRewardHistory", {}),
    ...(cloudHistory && typeof cloudHistory === "object" ? cloudHistory : {}),
  };
}

function mergePetSupplies(localSupplies, cloudSupplies, localUpdatedAt, cloudUpdatedAt) {
  if (cloudUpdatedAt > localUpdatedAt) return normalizePetSupplies(cloudSupplies);
  if (localUpdatedAt > cloudUpdatedAt) return normalizePetSupplies(localSupplies);
  const local = normalizePetSupplies(localSupplies);
  const cloud = normalizePetSupplies(cloudSupplies);
  return Object.fromEntries(Object.keys(defaultPetSupplies).map((name) => [
    name,
    Math.max(local[name], cloud[name]),
  ]));
}

function mergeCloudWithLocal(cloud) {
  const localAssets = localStorage.getItem(key("assets"));
  const localFundPortfolio = readStorage("fundPortfolio", null);
  const localFundCodes = localStorage.getItem(key("fundCodes"));
  const localPetUpdatedAt = Number(readStorage("petSuppliesUpdatedAt", 0)) || 0;
  const cloudPetUpdatedAt = Number(cloud.petSuppliesUpdatedAt || 0) || 0;
  const cloudFundPortfolio = Array.isArray(cloud.fundPortfolio)
    ? cloud.fundPortfolio
    : buildFundPortfolioFromCodes(cloud.fundCodes);
  const deletedHabitIds = uniqueIds([
    ...readDeletedIds("habits"),
    ...readStorage("deletedHabitIds", []),
    ...(Array.isArray(cloud.deletedHabitIds) ? cloud.deletedHabitIds : []),
    ...(Array.isArray(cloud[syncDeletedKey("habits")]) ? cloud[syncDeletedKey("habits")] : []),
  ]);
  const deletedHabitIdSet = new Set(deletedHabitIds);
  const deletedIdEntries = Object.fromEntries(syncedCollections.map((name) => [
    syncDeletedKey(name),
    name === "habits" ? deletedHabitIds : mergeDeletedIds(name, cloud),
  ]));
  const fundPortfolio = normalizeFundPortfolio(mergeSyncedItems(
    "fundPortfolio",
    Array.isArray(localFundPortfolio) ? localFundPortfolio : buildFundPortfolioFromCodes(localFundCodes),
    cloudFundPortfolio,
    cloud,
  ));
  const indexItems = normalizeIndexTrackerItems(mergeSyncedItems(
    "indexTrackerItems",
    normalizeIndexTrackerItems(readStorage("indexTrackerItems", indexTrackerItems)),
    cloud.indexTrackerItems,
    cloud,
  ));
  const deletedTmdbWatchlist = normalizeDeletedTmdbWatchlist([
    ...readStorage("deletedTmdbWatchlist", []),
    ...(Array.isArray(cloud.deletedTmdbWatchlist) ? cloud.deletedTmdbWatchlist : []),
  ]);
  const mergedWatchCheckins = mergeSyncedItems("watchCheckins", readStorage("watchCheckins", []), cloud.watchCheckins, cloud);
  const mergedConsultations = reconcileWatchProgress(filterDeletedTmdbConsultations(mergeSyncedItems("consultations", readStorage("consultations", []), cloud.consultations, cloud), deletedTmdbWatchlist), mergedWatchCheckins);
  const mergedAnniversaries = mergeSyncedItems("anniversaries", readStorage("anniversaries", []), cloud.anniversaries, cloud);
  return {
    notes: mergeSyncedItems("notes", readStorage("notes", []), cloud.notes, cloud),
    plans: mergeSyncedItems("plans", readStorage("plans", []), cloud.plans, cloud),
    consultations: syncConsultationStatusFromWatchCheckins(mergedConsultations, mergedWatchCheckins),
    deletedTmdbWatchlist,
    watchCheckins: mergedWatchCheckins,
    cinemaTickets: mergeSyncedItems("cinemaTickets", readStorage("cinemaTickets", []), cloud.cinemaTickets, cloud),
    assetRecords: mergeSyncedItems("assetRecords", readAssetRecords(), cloudAssetRecords(cloud), cloud),
    assetOrder: mergeAssetOrder(readStorage("assetOrder", null), cloud.assetOrder),
    subscriptionRecords: mergeSyncedItems("subscriptionRecords", readStorage("subscriptionRecords", []), cloud.subscriptionRecords, cloud),
    travelRecords: mergeSyncedItems("travelRecords", readStorage("travelRecords", []), cloud.travelRecords, cloud),
    dietRecords: mergeSyncedItems("dietRecords", readStorage("dietRecords", []), cloud.dietRecords, cloud),
    exerciseRecords: mergeSyncedItems("exerciseRecords", readStorage("exerciseRecords", []), cloud.exerciseRecords, cloud),
    weightRecords: mergeSyncedItems("weightRecords", readStorage("weightRecords", []), cloud.weightRecords, cloud),
    anniversaries: activeAccountId() === "test-workbench"
      ? archive2026HolidayRecords(mergedAnniversaries)
      : withDefaultChineseHolidays(mergedAnniversaries, mergeDeletedIds("anniversaries", cloud)),
    lifeGoals: mergeSyncedItems("lifeGoals", readStorage("lifeGoals", []), cloud.lifeGoals, cloud),
    bookShelf: mergeSyncedItems("bookShelf", readStorage("bookShelf", []), cloud.bookShelf, cloud),
    waterTarget: cloud.waterTarget != null && Number.isFinite(Number(cloud.waterTarget))
      ? Number(cloud.waterTarget)
      : Number(readStorage("waterTarget", defaultWaterTarget)) || defaultWaterTarget,
    habits: mergeById(readStorage("habits", readStorage("checkins", [])), cloud.habits || cloud.checkins)
      .filter((item) => !deletedHabitIdSet.has(item.id)),
    deletedHabitIds,
    [`done:${todayKey()}`]: {
      ...readStorage(`done:${todayKey()}`, {}),
      ...(cloud[`done:${todayKey()}`] || {}),
    },
    assets: typeof cloud.assets === "string" ? cloud.assets : normalizeSavedAssets(localAssets),
    watchAssets: normalizeSavedAssets(typeof cloud.watchAssets === "string" ? cloud.watchAssets : localStorage.getItem(key("watchAssets")), ""),
    fundPortfolio,
    fundCodes: fundPortfolio.map((item) => item.code).join(","),
    indexTrackerItems: indexItems,
    petSupplies: mergePetSupplies(readStorage("petSupplies", defaultPetSupplies), cloud.petSupplies, localPetUpdatedAt, cloudPetUpdatedAt),
    petSuppliesUpdatedAt: Math.max(localPetUpdatedAt, cloudPetUpdatedAt),
    petRewardHistory: mergePetRewardHistory(cloud.petRewardHistory),
    ...deletedIdEntries,
  };
}

function normalizeSavedAssets(assets, fallback = activeAccountId() === "test-workbench" ? "" : defaultAssets) {
  if (activeAccountId() === "test-workbench" && fallback === defaultAssets) fallback = "";
  if (assets === null || assets === undefined || assets === legacyDefaultAssets || assets === stockDefaultAssets) return fallback;
  try {
    if (Array.isArray(JSON.parse(assets))) return fallback;
  } catch {}
  return String(assets)
    .split(",")
    .map((item) => normalizeStockSymbol(item) || item.trim())
    .filter(Boolean)
    .join(",");
}

function normalizeStockSymbol(value, market = "auto") {
  const symbol = String(value || "").trim().toLowerCase();
  if (/^(sh|sz|bj)\d{6}$/.test(symbol) || /^hk\d{5}$/.test(symbol) || /^gb_[a-z0-9.-]+$/i.test(symbol) || /^hf_[a-z0-9]+$/i.test(symbol)) return symbol;
  if (market === "hk" && /^\d{1,5}$/.test(symbol)) return `hk${symbol.padStart(5, "0")}`;
  if (market === "us" && /^[a-z][a-z0-9.-]{0,9}$/i.test(symbol)) return `gb_${symbol}`;
  if (market === "auto" && /^\d{1,5}$/.test(symbol)) return `hk${symbol.padStart(5, "0")}`;
  if (market === "auto" && /^[a-z][a-z0-9.-]{0,9}$/i.test(symbol)) return `gb_${symbol}`;
  if (!/^\d{6}$/.test(symbol)) return "";
  if (/^(60|68|90)/.test(symbol)) return `sh${symbol}`;
  if (/^(00|30|20)/.test(symbol)) return `sz${symbol}`;
  if (/^(43|83|87|88)/.test(symbol)) return `bj${symbol}`;
  return symbol;
}

function migrateLegacyData() {
  if (activeAccountId() === "test-workbench") return;
  const existingNotes = readStorage("notes", null);
  const existingPlans = readStorage("plans", null);
  const existingConsultations = readStorage("consultations", null);

  if (!Array.isArray(existingNotes)) {
    const legacyMap = [
      ["food", "food"],
      ["review", "review"],
      ["treehole", "treehole"],
    ];
    const notes = legacyMap.flatMap(([page, type]) =>
      readStorage(`records:${page}`, []).map((record) => ({
        id: record.id || crypto.randomUUID(),
        date: todayKey(),
        type,
        title: record.title || "",
        content: record.note || "",
        mood: "",
        tags: splitTags(record.meta || record.group),
        time: record.time || nowText(),
      })),
    );
    tryWriteStorage("notes", notes);
  }

  if (!Array.isArray(existingPlans)) {
    const plans = readStorage("records:todo", []).map((record) => ({
      id: record.id || crypto.randomUUID(),
      date: todayKey(),
      title: record.title || "",
      priority: "中",
      status: "未完成",
      note: record.note || record.meta || "",
      time: record.time || nowText(),
    }));
    tryWriteStorage("plans", plans);
  }

  if (!Array.isArray(existingConsultations)) {
    const consultations = readStorage("records:chat", []).map((record) => ({
      id: record.id || crypto.randomUUID(),
      title: record.title || "",
      question: record.title || "",
      conclusion: record.note || "",
      source: record.meta || "AI chat",
      status: "待整理",
      tags: splitTags(record.group),
      nextAction: "",
      time: record.time || nowText(),
    }));
    tryWriteStorage("consultations", consultations);
  }
}

async function loadCloudItems(session, options = {}) {
  if (!session) return {};
  const response = await fetch("/api/sync", {
    headers: { Accept: "application/json", "X-Workbench-Account": session.user.id },
    cache: options.fresh ? "no-store" : "default", signal: options.signal,
  });
  const payload = await response.json().catch(error => { if (response.ok) throw error; return {}; });
  if (!response.ok) throw Object.assign(new Error(payload.error || "云同步读取失败"), {
    retryable: [408, 429, 500, 502, 503, 504].includes(response.status), retryAfter: Number(response.headers?.get("Retry-After")) || 0,
  });
  if (payload.userId && payload.userId !== session.user.id) throw new Error("账号已切换，请刷新页面");
  const items = payload.compressedItems
    ? decodeSyncPayload(payload.compressedItems, watchSyncDecodedLimit * 2).items || {}
    : payload.items || {};
  Object.defineProperty(items, "__watchRevision", { value: payload.revision ?? null, enumerable: false });
  Object.defineProperty(items, "__ordinaryRevision", { value: payload.ordinaryRevision ?? null, enumerable: false });
  return items;
}

let cloudWriteQueue = Promise.resolve();
const watchCloudNames = ["consultations", "watchCheckins", "deletedIds:consultations", "deletedIds:watchCheckins", "deletedTmdbWatchlist"];

function mergedWatchState(cloud, fallback = {}) {
  const deletions = {
    "deletedIds:consultations": uniqueIds([...mergeDeletedIds("consultations", cloud), ...(fallback["deletedIds:consultations"] || [])]),
    "deletedIds:watchCheckins": uniqueIds([...mergeDeletedIds("watchCheckins", cloud), ...(fallback["deletedIds:watchCheckins"] || [])]),
    deletedTmdbWatchlist: normalizeDeletedTmdbWatchlist([...readStorage("deletedTmdbWatchlist", []), ...(cloud.deletedTmdbWatchlist || []), ...(fallback.deletedTmdbWatchlist || [])]),
  };
  const context = { ...cloud, ...deletions };
  const localWatchCheckins = mergeSyncedItems("watchCheckins", fallback.watchCheckins || [], readStorage("watchCheckins", []), context);
  const localConsultations = mergeSyncedItems("consultations", fallback.consultations || [], readStorage("consultations", []), context);
  const watchCheckins = mergeSyncedItems("watchCheckins", localWatchCheckins, cloud.watchCheckins, context);
  const consultations = filterDeletedTmdbConsultations(mergeSyncedItems("consultations", localConsultations, cloud.consultations, context), deletions.deletedTmdbWatchlist);
  return { ...deletions, watchCheckins, consultations: reconcileWatchProgress(consultations, watchCheckins) };
}

async function saveWatchCloudState(session, prepare = cloud => ({ items: mergedWatchState(cloud) }), signal) {
  if (!session) return;
  const task = cloudWriteQueue.then(async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      signal?.throwIfAborted();
      if (activeAccountId() !== session.user.id) throw new Error("账号已切换，本次保存已停止");
      const cloud = await loadCloudItems(session, { fresh: true, signal });
      if (activeAccountId() !== session.user.id) throw new Error("账号已切换，本次保存已停止");
      const prepared = prepare(cloud);
      const changed = Object.entries(prepared.items).some(([name, value]) => JSON.stringify(cloud[name]) !== JSON.stringify(value));
      if (!changed) return { ...prepared, revision: cloud.__watchRevision ?? null };
      const request = { items: prepared.items, expectedRevision: cloud.__watchRevision ?? null };
      const plain = JSON.stringify(request);
      const body = new Blob([plain]).size > 2.5 * 1024 * 1024
        ? JSON.stringify({ watchEncoding: watchSyncEncoding, watchItems: encodeSyncPayload(prepared.items), expectedRevision: request.expectedRevision })
        : plain;
      const response = await fetch("/api/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Workbench-Account": session.user.id },
        body, signal,
      });
      const payload = await response.json().catch(error => { if (response.ok) throw error; return {}; });
      if (activeAccountId() !== session.user.id) throw new Error("账号已切换，本次保存已停止");
      if (response.status === 409 && payload.code === "SYNC_CONFLICT") continue;
      if (!response.ok) throw Object.assign(new Error(payload.error || "观影记录云端未完成，请重试"), {
        retryable: [408, 429, 500, 502, 503, 504].includes(response.status), retryAfter: Number(response.headers?.get("Retry-After")) || 0,
      });
      return { ...prepared, revision: payload.revision };
    }
    throw new Error("其他设备正在更新观影记录，请稍后重试；本机修改已保留");
  });
  cloudWriteQueue = task.catch(() => {});
  return task;
}

async function saveCloudItem(session, name, value, previousValue = []) {
  if (!session) return;
  if (watchCloudNames.includes(name)) {
    const result = await saveWatchCloudState(session, cloud => ({ items: mergedWatchState(cloud, { [name]: value }) }));
    return result.items[name];
  }
  return saveOrdinaryCloudChanges(session, cloud => {
    let nextValue = value;
    if (name.startsWith("deletedIds:")) {
      const localIds = new Set(uniqueIds(value));
      const removedIds = new Set(uniqueIds(previousValue).filter(id => !localIds.has(id)));
      nextValue = uniqueIds([...(Array.isArray(cloud[name]) ? cloud[name] : []), ...localIds])
        .filter(id => !removedIds.has(id));
    } else if (syncedCollections.includes(name)) {
      nextValue = mergeSyncedItems(name, value, cloud[name], cloud);
    }
    return { [name]: nextValue };
  });
}

async function saveOrdinaryCloudChanges(session, prepare = cloud => mergeCloudWithLocal(cloud)) {
  if (!session) return;
  const task = cloudWriteQueue.then(async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (activeAccountId() !== session.user.id) throw new Error("账号已切换，本次保存已停止");
      const cloud = await loadCloudItems(session, { fresh: true });
      if (activeAccountId() !== session.user.id) throw new Error("账号已切换，本次保存已停止");
      const target = prepare(cloud);
      const changes = Object.fromEntries(Object.entries(target).filter(([name, value]) => (
        !watchCloudNames.includes(name) && JSON.stringify(cloud[name]) !== JSON.stringify(value)
      )));
      if (!Object.keys(changes).length) return { ordinaryRevision: cloud.__ordinaryRevision ?? null, changed: false, items: target };
      const request = { changes, expectedOrdinaryRevision: cloud.__ordinaryRevision ?? null };
      const plain = JSON.stringify(request);
      const body = new Blob([plain]).size > 2.5 * 1024 * 1024
        ? JSON.stringify({ compressedChanges: encodeSyncPayload(changes), expectedOrdinaryRevision: request.expectedOrdinaryRevision })
        : plain;
      const response = await fetch("/api/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Workbench-Account": session.user.id },
        body,
      });
      const payload = await response.json().catch(() => ({}));
      if (activeAccountId() !== session.user.id) throw new Error("账号已切换，本次保存已停止");
      if (response.status === 409 && payload.code === "SYNC_CONFLICT") continue;
      if (!response.ok) throw new Error(payload.error || "云同步写入失败");
      return { ...payload, items: target };
    }
    throw new Error("其他设备正在更新云端记录，请稍后重试；本机修改已保留");
  });
  cloudWriteQueue = task.catch(() => {});
  return task;
}

async function saveMergedCloudCollection(session, name, value) {
  if (!session) return value;
  const saved = await saveWatchCloudState(session, cloud => ({ items: mergedWatchState(cloud, { [name]: value }) }));
  return saved.items[name];
}

function StatButton({ label, value, onClick }) {
  return (
    <button className="stat-card" type="button" onClick={onClick}>
      <span>{label}</span>
      <strong>{value}</strong>
    </button>
  );
}

function PetCompanionCard({ supplies, action, onUse, onRest }) {
  return (
    <section className={`dashboard-tile dashboard-tile-primary pet-card pet-action-${action.type}`} aria-label="宠物陪伴">
      <div className="pet-card-head">
        <div>
          <strong>鲸鱼娘</strong>
          <span key={supplies.happiness || 0} className={`pet-happiness ${supplies.happiness ? "pet-happiness-updated" : ""}`} role="status">幸福值 {supplies.happiness || 0}</span>
        </div>
        <small>{action.text}</small>
      </div>
      <div className="pet-stage" aria-hidden="true">
        <WhaleCompanion action={action} onRest={onRest} />
      </div>
      <div className="pet-supplies" aria-label="鲸鱼娘互动">
        {petSupplyItems.map((item) => (
          <button type="button" key={item.id} onClick={() => onUse(item.id)} disabled={!supplies[item.id]} title={item.action} aria-label={`${item.label}，剩余 ${supplies[item.id] || 0} 次`} aria-pressed={action.type === item.id}>
            <span className="pet-action-preview" aria-hidden="true"><img src={bundledAssetUrl(`/codex-pets/whale-girl/preview-${item.preview}.webp`)} alt="" width="64" height="64" /><span className="pet-action-count">{supplies[item.id] || 0}<span className="pet-action-count-unit">次</span></span></span>
            <small>{item.label}</small>
          </button>
        ))}
      </div>
    </section>
  );
}

function SkillOverview({ open, skills, activePage, stats, session, onClose, onSelect }) {
  const dialogRef = useRef(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return undefined;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const workArea = document.querySelector(".work-area");
    const previousOverflow = workArea?.style.overflow;
    const bodyOverflow = document.body.style.overflow;
    if (workArea) workArea.style.overflow = "hidden";
    document.body.style.overflow = "hidden";
    dialog.showModal();
    return () => {
      dialog.close();
      if (workArea) workArea.style.overflow = previousOverflow;
      document.body.style.overflow = bodyOverflow;
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [open]);
  if (!open) return null;
  return (
    <dialog ref={dialogRef} className="overview-dialog" aria-labelledby="skill-overview-title" onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <section className="overview-drawer" aria-label="技能总览">
      <div className="overview-backdrop" onClick={onClose} />
      <div className="overview-panel">
        <div className="panel-head">
          <div>
            <h2 id="skill-overview-title">技能总览</h2>
            <p>从这里快速进入每个小技能</p>
          </div>
          <button className="chip-button" type="button" onClick={onClose}>关闭</button>
        </div>
        <div className="overview-metrics">
          <div>
            <span>当前页</span>
            <strong>{pageNames[activePage]}</strong>
          </div>
          <div>
            <span>今日待办</span>
            <strong>{stats.todayPending} 条</strong>
          </div>
          <div>
            <span>模式</span>
            <strong>{session ? "云同步" : "本地"}</strong>
          </div>
        </div>
        <div className="skill-grid">
          {skills.map((skill) => (
            <button
              className={`skill-card ${skill.id === activePage ? "active" : ""}`}
              type="button"
              key={skill.id}
              onClick={() => {
                onSelect(skill.id);
                onClose();
              }}
            >
              <span><CrewNavIcon name={skill.icon} /></span>
              <strong>{skill.name}</strong>
              <small className="skill-badge">{skill.badge}</small>
              <small>{skill.summary}</small>
            </button>
          ))}
        </div>
      </div>
    </section>
    </dialog>
  );
}

function DesktopContextRail({ activePage, displayMode, ponyTheme, session, stats, skills, onSelect, onToggleDisplayMode, onChangeTheme }) {
  const clock = useLiveClock();
  const activeSkill = skills.find((skill) => skill.id === activePage) || skills[0];
  const dateKey = visibleTodayKey(clock);
  const todayStats = [
    { label: "任务", value: stats.plans },
    { label: "追剧", value: stats.consultations },
    { label: "饮食", value: stats.dietToday },
    { label: "签到", value: stats.checkin },
  ];

  return (
    <aside className="desktop-context-rail" aria-label="网页端概览">
      <section className="desktop-context-card desktop-context-hero">
        <span>七夜online</span>
        <strong>{clock}</strong>
        <small>{dateKey} · {session ? "云同步在线" : "本地模式"}</small>
        <button type="button" onClick={onToggleDisplayMode}>{displayMode === "desktop" ? "切回手机端" : "切到网页端"}</button>
      </section>

      <section className="desktop-context-card">
        <div className="desktop-card-head">
          <span>当前模块</span>
          <b>{activeSkill?.badge}</b>
        </div>
        <div className="desktop-active-module">
          <span><CrewNavIcon name={activeSkill?.icon || "home"} /></span>
          <div>
            <strong>{activeSkill?.name}</strong>
            <small>{pageDescriptions[activePage] || activeSkill?.summary}</small>
          </div>
        </div>
      </section>

      <section className="desktop-context-card">
        <div className="desktop-card-head">
          <span>今日概览</span>
          <b>{hasLiveClock(clock) ? dateKey.slice(5) : "--"}</b>
        </div>
        <div className="desktop-stat-grid">
          {todayStats.map((item) => (
            <div key={item.label}>
              <span>{item.label}</span>
              <strong>{item.value}</strong>
            </div>
          ))}
        </div>
      </section>

      <section className="desktop-context-card">
        <div className="desktop-card-head">
          <span>快速切换</span>
          <b>{skills.length}</b>
        </div>
        <div className="desktop-switch-list">
          {skills.filter((skill) => skill.id !== activePage).slice(0, 5).map((skill) => (
            <button type="button" key={skill.id} onClick={() => onSelect(skill.id)}>
              <span><CrewNavIcon name={skill.icon} /></span>
              <div>
                <strong>{skill.name}</strong>
                <small>{skill.summary}</small>
              </div>
            </button>
          ))}
        </div>
      </section>

      <section className="desktop-context-card">
        <div className="desktop-card-head">
          <span>主题</span>
          <b>{ponyThemes.find((theme) => theme.id === ponyTheme)?.name || "默认"}</b>
        </div>
        <div className="desktop-theme-dots">
          {ponyThemes.map((theme) => (
            <button
              className={ponyTheme === theme.id ? "active" : ""}
              type="button"
              key={theme.id}
              onClick={() => onChangeTheme(theme.id)}
              aria-label={`切换到${theme.name}主题`}
              style={{ "--dot-main": theme.primary, "--dot-accent": theme.accent }}
            />
          ))}
        </div>
      </section>
    </aside>
  );
}

function WeatherCard({ compact = false, clock = "--:--", phoneApp = false }) {
  const [weather, setWeather] = useState(null);
  const [status, setStatus] = useState("正在读取天气...");
  const [expanded, setExpanded] = useState(false);
  const dateKey = visibleTodayKey(clock);

  async function loadWeather(force = false) {
    const cache = readStorage("weatherCache", null);
    if (cache) setWeather(cache);
    if (!force && cache?.forecast?.some((day) => day.date === dateKey) && Date.now() - cache.savedAt < 30 * 60 * 1000) {
      setWeather(cache);
      setStatus(`天气缓存 · ${nowText(new Date(cache.savedAt))}`);
      return;
    }

    try {
      const response = await fetch("https://api.open-meteo.com/v1/forecast?latitude=31.4912&longitude=120.3119&current=temperature_2m,weather_code,wind_speed_10m&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=Asia%2FShanghai&forecast_days=5");
      if (!response.ok) throw new Error("天气暂时不可用");
      const data = await response.json();
      if (!data.daily?.time?.length) throw new Error("天气预报暂缺");
      const forecast = (data.daily?.time || []).map((date, index) => ({
        date,
        code: data.daily?.weather_code?.[index],
        max: data.daily?.temperature_2m_max?.[index],
        min: data.daily?.temperature_2m_min?.[index],
        rain: data.daily?.precipitation_probability_max?.[index],
      }));
      const next = {
        savedAt: Date.now(),
        location: "无锡",
        current: data.current?.temperature_2m,
        code: data.current?.weather_code,
        wind: data.current?.wind_speed_10m,
        max: forecast[0]?.max,
        min: forecast[0]?.min,
        rain: forecast[0]?.rain,
        forecast,
      };
      writeStorage("weatherCache", next);
      setWeather(next);
      setStatus(`天气已更新 · ${nowText()}`);
    } catch {
      setStatus(cache ? `天气更新失败 · ${nowText(new Date(cache.savedAt))}` : "天气暂时不可用");
    }
  }

  useEffect(() => {
    loadWeather();
  }, [dateKey]);

  const forecast = <div className="weather-forecast">
    {(weather?.forecast || []).slice(0, 5).map((day) => (
      <div key={day.date}>
        <span>{day.date.slice(5).replace("-", "/")}</span>
        <WeatherMotionIcon code={day.code} />
        <strong>{weatherLabel(day.code)}</strong>
        <small>{day.min ?? "--"}° /<wbr /> {day.max ?? "--"}°</small>
      </div>
    ))}
  </div>;

  if (phoneApp) return (
    <section className="panel weather-panel compact weather-strip" aria-label="天气">
      <button className="weather-toggle" type="button" aria-expanded={expanded} aria-controls="weather-more" onClick={() => setExpanded(!expanded)}>
        <WeatherMotionIcon code={weather?.code} />
        <span className="weather-city">{weather?.location || "无锡"}<b>{weather?.current ?? "--"}°</b></span>
        <span className="weather-range">{weather ? <>{weatherLabel(weather.code)}<small>{weather.min ?? "--"}° / {weather.max ?? "--"}°</small></> : status}</span>
        {weather && <span className="rain-chance" aria-label={"降水概率 " + (weather.rain ?? "--") + "%"}>
          <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M12 3C9 8 5 11 5 15a7 7 0 0 0 14 0c0-4-4-7-7-12Z" /></svg>{weather.rain ?? "--"}%
        </span>}
        <SelectChevron />
      </button>
      <div id="weather-more" inert={!expanded} aria-hidden={!expanded}><div>
        <div className="forecast-head"><b>未来 5 天</b><small role="status">{status}</small><button className="chip-button" type="button" onClick={() => loadWeather(true)}>刷新</button></div>
        {forecast}
        <TomorrowWeatherAdvice weather={weather} dateKey={dateKey} />
      </div></div>
    </section>
  );

  return (
    <section className={compact ? "panel weather-panel compact" : "panel weather-panel"}>
      <div className="panel-head">
        <div>
          <h2>天气</h2>
          <p>{status}</p>
        </div>
        <button className="chip-button" type="button" onClick={() => loadWeather(true)}>刷新</button>
      </div>
      <div className="weather-main">
        <div>
          <span>{weather?.location || "无锡"} · {dateKey} · <ClockText /></span>
          <strong>{weather ? `${weather.current ?? "--"}°` : "--"}</strong>
          <small className="weather-summary">{weather ? <><span>{weatherLabel(weather.code)}</span><span>{weather.min ?? "--"}° / {weather.max ?? "--"}°</span><span>降水 {weather.rain ?? "--"}%</span></> : "正在读取无锡天气"}</small>
        </div>
        <b className="weather-badge">
          <span><WeatherMotionIcon code={weather?.code} /></span>
          <small>{weather ? weatherLabel(weather.code) : "天气"}</small>
        </b>
      </div>
      {forecast}
      <TomorrowWeatherAdvice weather={weather} dateKey={dateKey} />
    </section>
  );
}

function weatherIcon(code) {
  return <WeatherMotionIcon code={code} />;
}

function outfitAdvice(day, period = "今日") {
  if (day?.max == null || day?.min == null || !Number.isFinite(Number(day.max)) || !Number.isFinite(Number(day.min))) {
    return { title: "穿衣建议待更新", items: [], note: "温度预报暂缺，请刷新天气。" };
  }
  const max = Number(day.max);
  const min = Number(day.min);
  const rain = day.rain == null ? null : Number(day.rain);
  const label = weatherLabel(day?.code);
  const items = [];
  let title = "轻便通勤";

  if (max >= 32) {
    title = "清爽防晒";
    items.push("速干短袖", "轻薄短裤或工装长裤", "遮阳帽或防晒衣");
  } else if (max >= 26) {
    title = "夏季舒适";
    items.push("短袖 T 恤", "薄款休闲裤", "透气运动鞋");
  } else if (max >= 20) {
    title = "薄外套搭配";
    items.push("轻薄夹克", "直筒休闲裤");
  } else if (max >= 12) {
    title = "保暖层次";
    items.push("夹克或风衣", "牛仔裤/工装裤");
  } else {
    title = "冬季保暖";
    items.push("羽绒服或厚外套", "长裤和围巾");
  }

  if (min <= 18 && max - min >= 7) items.push("早晚加一件外套");
  if (min <= 10 && max >= 20) items.push("早晨偏冷，外套选保暖款");
  if (rain >= 45 || label.includes("雨")) items.push("带伞，鞋子选防滑");
  if (label === "降雪") items.push("穿防滑防水鞋，注意保暖");

  return {
    title,
    items,
    labels: max >= 32 ? ["上装", "下装", "防晒"] : max >= 26 ? ["上装", "下装", "鞋履"] : ["外套", max >= 12 ? "下装" : "搭配"],
    note: `无锡${period} ${label}，${min}° / ${max}°${rain == null ? "，降水概率暂缺" : `，降水概率 ${rain}%`}。`,
  };
}

function tomorrowWeatherAdvice(weather, dateKey) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return null;
  const date = new Date(`${dateKey}T12:00:00`);
  date.setDate(date.getDate() + 1);
  const tomorrowKey = toDateKey(date);
  const tomorrow = weather?.forecast?.find((day) => day.date === tomorrowKey);
  const outfit = outfitAdvice(tomorrow, "明天");
  if (!outfit.items.length) return null;
  const today = weather.forecast.find((day) => day.date === dateKey);
  const alerts = [];
  const drops = ["min", "max"].map((field) => today?.[field] == null ? 0 : Number(today[field]) - Number(tomorrow[field]));
  const drop = Math.max(...drops);
  if (drop >= 4) alerts.push(`明天降温约 ${Math.round(drop)}°，比今天多备一件外套`);
  const label = weatherLabel(tomorrow.code);
  if (Number(tomorrow.rain) >= 45 || label.includes("雨")) alerts.push("出门带伞，雨天穿防滑鞋");
  if (label === "雷雨") alerts.push("留意雷雨，减少露天停留");
  if (label === "降雪") alerts.push("留意雨雪路滑，穿防滑防水鞋");
  if (label === "有雾") alerts.push("早晨可能有雾，通勤留足时间");
  return { date: tomorrowKey, day: tomorrow, outfit, alerts };
}

function TomorrowWeatherAdvice({ weather, dateKey }) {
  const advice = tomorrowWeatherAdvice(weather, dateKey);
  const reminders = advice ? [...advice.outfit.items.slice(advice.outfit.labels.length).filter((item) => !/带伞|防滑防水鞋/.test(item)), ...advice.alerts] : [];
  return (
    <section className="tomorrow-weather-advice" aria-label="明日穿衣与出行">
      <div className="tomorrow-advice-heading"><WorkbenchIcon name="wear" /><strong>明日穿衣与出行</strong>{advice && <time dateTime={advice.date}>{advice.date.slice(5).replace("-", "/")}</time>}</div>
      {advice ? <>
        <div className="tomorrow-weather-overview">
          <div><p className="tomorrow-temperature" aria-label={`最低 ${advice.day.min} 度，最高 ${advice.day.max} 度`}><span>{advice.day.min}°</span><span className="tomorrow-temperature-divider">/</span><strong>{advice.day.max}°</strong></p><p className="tomorrow-weather-summary">{weatherLabel(advice.day.code)}<span>·</span>{advice.day.rain == null ? "降水概率暂缺" : `降水概率 ${advice.day.rain}%`}</p></div>
          <WeatherMotionIcon code={advice.day.code} />
        </div>
        <dl className="tomorrow-outfit">{advice.outfit.items.slice(0, advice.outfit.labels.length).map((item, index) => <div key={item}><dt>{advice.outfit.labels[index]}</dt><dd>{item.replace("/", " / ")}</dd></div>)}</dl>
        {reminders.length > 0 && <div className="tomorrow-reminders"><span>出门提醒</span><ul>{reminders.map((reminder) => <li key={reminder}>{reminder}</li>)}</ul></div>}
      </> : <p className="tomorrow-weather-empty">明日预报尚未更新，点刷新获取穿衣与出行建议。</p>}
    </section>
  );
}

function ClothingAssistant() {
  const [weather, setWeather] = useState(null);
  const [status, setStatus] = useState("正在读取无锡天气...");

  async function loadWearWeather(force = false) {
    const cache = readStorage("wearWeatherCache", null);
    if (cache) setWeather(cache);
    if (!force && cache?.forecast?.some((day) => day.date === todayKey()) && Date.now() - cache.savedAt < 30 * 60 * 1000) {
      setWeather(cache);
      setStatus(`天气缓存 · ${nowText(new Date(cache.savedAt))}`);
      return;
    }

    try {
      const response = await fetch("https://api.open-meteo.com/v1/forecast?latitude=31.4912&longitude=120.3119&current=temperature_2m,weather_code,wind_speed_10m&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=Asia%2FShanghai&forecast_days=5");
      if (!response.ok) throw new Error("天气暂时不可用");
      const data = await response.json();
      if (!data.daily?.time?.length) throw new Error("天气预报暂缺");
      const forecast = (data.daily?.time || []).map((date, index) => ({
        date,
        code: data.daily?.weather_code?.[index],
        max: data.daily?.temperature_2m_max?.[index],
        min: data.daily?.temperature_2m_min?.[index],
        rain: data.daily?.precipitation_probability_max?.[index],
      }));
      const next = {
        savedAt: Date.now(),
        current: data.current?.temperature_2m,
        code: data.current?.weather_code,
        wind: data.current?.wind_speed_10m,
        forecast,
      };
      writeStorage("wearWeatherCache", next);
      setWeather(next);
      setStatus(`江苏无锡 · 已更新 ${nowText()}`);
    } catch {
      setStatus(cache ? `天气更新失败 · ${nowText(new Date(cache.savedAt))}` : "天气暂时不可用");
    }
  }

  useEffect(() => {
    loadWearWeather();
  }, []);

  const today = weather?.forecast?.find((day) => day.date === todayKey());
  const advice = outfitAdvice(today);

  return (
    <section className="wear-shell">
      <div className="wear-title">
        <span>👕</span>
        <div>
          <h2>穿衣助手</h2>
          <p>定位：江苏无锡 · 最近五天天气 / 今日穿搭</p>
        </div>
      </div>

      <section className="wear-weather-card">
        <div>
          <span>{weatherIcon(weather?.code)}</span>
          <strong>{weather?.current ?? today?.max ?? "--"}°C</strong>
          <small>江苏无锡</small>
        </div>
        <div>
          <h2>{weatherLabel(weather?.code || today?.code)}</h2>
          <p>当前风速 {weather?.wind ?? "--"} km/h</p>
          <button className="chip-button" type="button" onClick={() => loadWearWeather(true)}>刷新</button>
        </div>
      </section>

      <section className="wear-card">
        <div className="panel-head">
          <div>
            <h2>最近五天天气</h2>
            <p>{status}</p>
          </div>
        </div>
        <div className="wear-forecast">
          {(weather?.forecast || []).map((day, index) => (
            <div key={day.date}>
              <span>{index === 0 ? "今天" : day.date.slice(5).replace("-", "/")}</span>
              <b>{weatherIcon(day.code)}</b>
              <strong>{day.min ?? "--"}°/{day.max ?? "--"}°</strong>
              <small>{weatherLabel(day.code)} · {day.rain ?? 0}%</small>
            </div>
          ))}
        </div>
      </section>

      <section className="wear-card outfit-card">
        <div className="panel-head">
          <div>
            <h2>今日穿搭 · {todayKey()}</h2>
            <p>{advice.note}</p>
          </div>
        </div>
        <div className="outfit-main">
          <span>👕</span>
          <div>
            <strong>{advice.title}</strong>
            <p>{advice.items.join(" / ")}</p>
          </div>
        </div>
        <div className="outfit-tags">
          {advice.items.map((item) => <span key={item}>{item}</span>)}
        </div>
      </section>
      <TomorrowWeatherAdvice weather={weather} dateKey={todayKey()} />
    </section>
  );
}

const watchTabs = [["today", "追剧日历"], ["recent", "最近追更"], ["cinema", "票根纪念"], ["tv", "电视剧"], ["movies", "电影"], ["variety", "综艺"], ["anime", "动漫"]].map(([id, label]) => ({ id, label }));

const newsTabs = [
  { id: "weibo", label: "微博热搜", icon: "flame" },
  { id: "bilibili", label: "B站热搜", icon: "screen" },
  { id: "douyin", label: "抖音热搜", icon: "music" },
  { id: "sina", label: "新浪热榜", icon: "news" },
  { id: "weread", label: "微信读书", icon: "book" },
  { id: "history", label: "历史上的今天", icon: "scroll" },
];

function NewsBoard({ androidApp }) {
  const requestId = useRef(0);
  const [category, setCategory] = useState("weibo");
  const [news, setNews] = useState([]);
  const [status, setStatus] = useState("正在读取新闻...");
  const [error, setError] = useState("");

  async function loadNews(nextCategory = category, force = false) {
    const id = ++requestId.current;
    setError("");
    const cacheKey = `newsCache:${nextCategory}`;
    const cache = readStorage(cacheKey, null);
    if (!force && cache && Date.now() - cache.savedAt < 10 * 60 * 1000) {
      setNews(cache.news || []);
      setStatus(`缓存新闻 · ${nowText(new Date(cache.savedAt))}`);
      return;
    }

    if (!force) setNews([]);
    setStatus("正在更新新闻...");
    try {
      const response = await fetch(`/api/news?category=${encodeURIComponent(nextCategory)}`);
      const data = await response.json();
      if (id !== requestId.current) return;
      const nextNews = Array.isArray(data.news) ? data.news : [];
      setError(data.error || "");
      setNews(nextNews);
      if (nextNews.length) writeStorage(cacheKey, { savedAt: Date.now(), news: nextNews });
      setStatus(`${data.source || "免费新闻源"} · ${nowText()}`);
    } catch {
      if (id !== requestId.current) return;
      if (cache?.news) {
        setError("");
        setNews(cache.news);
        setStatus(`新闻更新失败，显示缓存 · ${nowText(new Date(cache.savedAt))}`);
      } else {
        setError("新闻接口暂时不可用，请稍后刷新。");
        setNews([]);
        setStatus("新闻暂时不可用");
      }
    }
  }

  useEffect(() => {
    loadNews(category);
    return () => { requestId.current += 1; };
  }, [category]);

  const activeTab = newsTabs.find((item) => item.id === category) || newsTabs[0];

  return (
    <section className="news-shell">
      {androidApp ? <CategoryRail items={newsTabs} selected={category} onSelect={setCategory} panelId="news-content" label="热榜来源" /> : <>
      <div className="news-title">
        <span><MotionIcon name="news" tone="light" /></span>
        <div>
          <h2>热榜时讯</h2>
          <p>微博 · B站 · 抖音 · 新浪 · 微信读书 · 历史上的今天</p>
        </div>
      </div>
      <div className="news-tabs">
        {newsTabs.map((item) => (
          <button className={category === item.id ? "active" : ""} type="button" key={item.id} onClick={() => setCategory(item.id)}>
            <span><MotionIcon name={item.icon} /></span>{item.label}
          </button>
        ))}
      </div>
      </>}
      <section className="news-card" {...(androidApp ? { role: "tabpanel", id: "news-content", "aria-labelledby": "news-content-" + category, tabIndex: 0 } : {})}>
        <div className="panel-head">
          <div>
            <h2 className="icon-heading"><MotionIcon name={activeTab.icon} />{activeTab.label}</h2>
            <p>{status}</p>
          </div>
          <button className="chip-button" type="button" onClick={() => loadNews(category, true)}>刷新</button>
        </div>
        <div className="news-list">
          {error && <p className="news-error">{error}</p>}
          {news.length === 0 && <p className="empty">还没有新闻数据，请稍后刷新。</p>}
          {news.map((item, index) => (
            <a className="news-row" href={item.url || "#"} target="_blank" rel="noreferrer" key={`${item.title}-${index}`}>
              <span>{index + 1}</span>
              <div>
                <strong>{item.title}</strong>
                <small>{[item.source, item.publishedAt ? item.publishedAt.slice(0, 16) : ""].filter(Boolean).join(" · ")}</small>
              </div>
            </a>
          ))}
        </div>
      </section>
    </section>
  );
}

function useLiveClock() {
  const [clock, setClock] = useState("--:--:--");
  useEffect(() => {
    setClock(clockText());
    const timer = setInterval(() => setClock(clockText()), 1000);
    return () => clearInterval(timer);
  }, []);
  return clock;
}

function useCalendarDay() {
  const [day, setDay] = useState(() => todayKey());
  useEffect(() => {
    const refresh = () => setDay(todayKey());
    const timer = setInterval(refresh, 30000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  return day;
}

function ClockText() {
  return useLiveClock();
}

function TodayTimePanel({ onOverview }) {
  const clock = useLiveClock();
  const [hour, minute, second] = String(clock || "").split(":").map(Number);
  const safeHour = Number.isFinite(hour) ? hour % 12 : 0;
  const safeMinute = Number.isFinite(minute) ? minute : 0;
  const safeSecond = Number.isFinite(second) ? second : 0;
  const timeParts = hasLiveClock(clock) ? clock.split(":") : ["--", "--", "--"];

  return (
    <section className="today-time-panel" aria-label="今日时间">
      <svg className="clock-dial" viewBox="0 0 100 100" aria-hidden="true">
        <circle className="clock-dial-ring" cx="50" cy="50" r="48" />
        {Array.from({ length: 60 }, (_, index) => (
          <line
            key={index}
            className={index % 5 === 0 ? "clock-tick clock-tick-major" : "clock-tick"}
            x1="50"
            y1="7"
            x2="50"
            y2={index % 5 === 0 ? "13" : "9"}
            transform={`rotate(${index * 6} 50 50)`}
          />
        ))}
        <g className="clock-numerals"><text x="50" y="25">12</text><text x="77" y="53">3</text><text x="50" y="81">6</text><text x="23" y="53">9</text></g>
        <line
          className="clock-hour-hand"
          x1="50"
          y1="50"
          x2="50"
          y2="31"
          transform={`rotate(${safeHour * 30 + safeMinute * 0.5} 50 50)`}
        />
        <line
          className="clock-minute-hand"
          x1="50"
          y1="50"
          x2="50"
          y2="22"
          transform={`rotate(${safeMinute * 6 + safeSecond * 0.1} 50 50)`}
        />
        <line
          className="clock-second-hand"
          x1="50"
          y1="58"
          x2="50"
          y2="18"
          transform={`rotate(${safeSecond * 6} 50 50)`}
        />
        <circle className="clock-center" cx="50" cy="50" r="3.2" />
      </svg>
      <div className="clock-copy">
        <time className="clock-digital" aria-label={clock}><strong>{timeParts[0]}:{timeParts[1]}</strong><span className="clock-seconds">{timeParts[2]}</span></time>
        <span className="clock-calendar">{visibleTodayDisplay(clock)}</span>
      </div>
      {onOverview && <button className="ios-intro-action" type="button" onClick={onOverview} aria-label="打开工作台总览">总览</button>}
    </section>
  );
}

function DailyQuoteCard() {
  const fallbackQuote = {
    text: "人生没有白走的路，每一步都算数。",
    from: "本地备用",
    author: "",
  };
  const [quote, setQuote] = useState(fallbackQuote);
  const [status, setStatus] = useState("每日更新");

  useEffect(() => {
    const cacheKey = `dailyQuote:${todayKey()}`;
    const cache = readStorage(cacheKey, null);
    if (cache?.text) {
      setQuote(cache);
      setStatus("今日已更新");
      return;
    }

    fetch("/api/daily-quote")
      .then((response) => response.json())
      .then((data) => {
        const nextQuote = {
          text: data.text || fallbackQuote.text,
          from: data.from || fallbackQuote.from,
          author: data.author || "",
        };
        setQuote(nextQuote);
        writeStorage(cacheKey, nextQuote);
        setStatus("今日已更新");
      })
      .catch(() => {
        setStatus("使用本地备用");
      });
  }, []);

  const source = [quote.author, quote.from].filter(Boolean).join(" · ");

  return (
    <section className="daily-quote-card">
      <div className="panel-head">
        <h2 className="icon-heading"><MotionIcon name="quote" />今日金句</h2>
        <span className="tag">{status}</span>
      </div>
      <strong>{quote.text}</strong>
      <p>{source || "每天给自己一句提醒"}</p>
    </section>
  );
}

function normalizeMarketQuote(quote) {
  const mappedName = marketSymbolNames[quote.symbol];
  const name = String(quote.name || "");
  const brokenName = !name || name.includes("\uFFFD") || /^[\d.]+$/.test(name);
  return { ...quote, name: mappedName || (brokenName ? quote.symbol : name) };
}

function mediaKind(item) {
  const sourceType = String(item?.tmdbMediaType || item?.media_type || item?.mediaType || "").toLowerCase();
  if (sourceType.startsWith("movie")) return "movie";
  if (sourceType.startsWith("tv")) return "tv";
  const type = String(item?.type || "").trim();
  if (type === "电影") return "movie";
  if (["电视剧", "剧集", "动漫", "综艺", "纪录片"].includes(type)) return "tv";
  return "tv";
}

function sourceMediaKind(item) {
  const sourceType = String(item?.tmdbMediaType || item?.media_type || item?.mediaType || "").toLowerCase();
  if (sourceType.startsWith("movie")) return "movie";
  if (sourceType.startsWith("tv")) return "tv";
  return mediaKind(item);
}

function recommendationItemKey(item) {
  const tmdbId = String(item?.tmdbId || "").trim();
  if (tmdbId) return `tmdb:${sourceMediaKind(item)}:${tmdbId}`;
  return `${String(item?.source || "").toLowerCase()}:${String(item?.titleZh || item?.title || "").trim().toLowerCase()}:${item?.airDate || ""}`;
}

function recommendationKind(sectionId) {
  if (String(sectionId || "").startsWith("movie")) return "movie";
  return "tv";
}

function normalizeRecommendationItem(item, sectionId) {
  const kind = recommendationKind(sectionId);
  const category = String(sectionId || "").startsWith("anime")
    ? "anime"
    : String(sectionId || "").startsWith("variety")
      ? "variety"
      : kind;
  return {
    ...item,
    tmdbMediaType: kind,
    type: category === "movie" ? "电影" : category === "anime" ? "动漫" : category === "variety" ? "综艺" : "电视剧",
    category,
  };
}

function formatMarketAmount(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "--";
  if (amount >= 100000000) return `${(amount / 100000000).toFixed(1)}亿`;
  if (amount >= 10000) return `${(amount / 10000).toFixed(1)}万`;
  return amount.toLocaleString();
}

function tmdbMediaType(item) {
  return mediaKind(item);
}

function tmdbItemKey(item) {
  return item.tmdbId ? `tmdb:${tmdbMediaType(item)}:${item.tmdbId}` : "";
}

function consultationKey(item) {
  if (item.tmdbId) return tmdbItemKey(item);
  if (item.traktId) return `trakt:${tmdbMediaType(item)}:${item.traktId}`;
  return `title:${String(mediaTitle(item)).trim().toLowerCase()}`;
}

function normalizeSeriesTitle(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[：:：]?\s*(season|series)\s*\d+.*$/i, "")
    .replace(/[：:：]?\s*s\d+.*$/i, "")
    .replace(/[：:：]?\s*第\s*[一二三四五六七八九十百千万\d]+\s*[季部篇].*$/i, "")
    .replace(/[：:：]?\s*part\.?\s*\d+.*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function watchStatsKey(item) {
  const titleKey = normalizeSeriesTitle(mediaTitle(item) || item?.titleZh || item?.title || item?.originalTitle);
  if (titleKey) return `series:${titleKey}`;
  return consultationKey(item) || `id:${item?.id || ""}`;
}

function countUniqueWatchItems(items, predicate = () => true) {
  const keys = new Set();
  (Array.isArray(items) ? items : []).forEach((item) => {
    if (predicate(item)) keys.add(watchStatsKey(item));
  });
  return keys.size;
}

function hasCompleteEpisodeSet(episodes, episodeCount, episodeNumbers) {
  const count = Number(episodeCount);
  if (!Number.isSafeInteger(count) || count <= 0) return false;
  const watched = new Set((Array.isArray(episodes) ? episodes : []).map(Number));
  const expected = episodeNumbers?.length ? [...new Set(episodeNumbers.map(Number))] : Array.from({ length: count }, (_, index) => index + 1);
  if (expected.length !== count) return false;
  for (const episode of expected) {
    if (!watched.has(episode)) return false;
  }
  return true;
}

function mediaAliasKeys(item) {
  const keys = new Set();
  if (item?.id) keys.add(`id:${item.id}`);
  if (item?.tmdbId) keys.add(tmdbItemKey(item));
  if (item?.traktId) keys.add(`trakt:${tmdbMediaType(item)}:${item.traktId}`);
  [item?.title, item?.titleZh, item?.originalTitle, mediaTitle(item)].forEach((title) => {
    const normalized = String(title || "").trim().toLowerCase();
    if (normalized) keys.add(`title:${normalized}`);
  });
  return Array.from(keys).filter(Boolean);
}

function watchStatusRank(status) {
  return { "想看的剧": 1, "正在看": 2, "看过的剧": 3, "暂停/弃剧": 0, "已归档": 0 }[status] || 0;
}

function mergeConsultationRecord(base, incoming) {
  const baseUpdatedAt = itemUpdatedAt(base);
  const incomingUpdatedAt = itemUpdatedAt(incoming);
  const newer = incomingUpdatedAt > baseUpdatedAt ? incoming : base;
  const older = newer === incoming ? base : incoming;
  const baseStatus = watchStatusRank(base?.status);
  const incomingStatus = watchStatusRank(incoming?.status);
  const status = baseUpdatedAt && incomingUpdatedAt && baseUpdatedAt !== incomingUpdatedAt
    ? newer.status
    : incomingStatus > baseStatus ? incoming.status : base.status;
  const merged = {
    ...older,
    ...newer,
    status: status || newer.status || older.status,
    seasonProgress: { ...(older?.seasonProgress || {}), ...(newer?.seasonProgress || {}) },
    seasonRatings: { ...(older?.seasonRatings || {}), ...(newer?.seasonRatings || {}) },
    seasonEpisodeCounts: { ...(older?.seasonEpisodeCounts || {}), ...(newer?.seasonEpisodeCounts || {}) },
    seasonEpisodeNumbers: { ...(older?.seasonEpisodeNumbers || {}), ...(newer?.seasonEpisodeNumbers || {}) },
    updatedAt: Math.max(baseUpdatedAt, incomingUpdatedAt),
  };
  const reviewOwner = Number(base.reviewUpdatedAt || baseUpdatedAt) >= Number(incoming.reviewUpdatedAt || incomingUpdatedAt) ? base : incoming;
  merged.review = reviewOwner.review ?? merged.review;
  merged.reviewUpdatedAt = Math.max(Number(base.reviewUpdatedAt || 0), Number(incoming.reviewUpdatedAt || 0));
  return mergeWatchSourceFields(merged, older);
}

function canMergeConsultations(base, incoming, matchedKey) {
  if (tmdbMediaType(base) !== tmdbMediaType(incoming)) return false;
  const baseTmdb = String(base?.tmdbId || "").trim();
  const incomingTmdb = String(incoming?.tmdbId || "").trim();
  if (baseTmdb && incomingTmdb && baseTmdb !== incomingTmdb) return false;
  if (base?.traktId && incoming?.traktId && String(base.traktId) !== String(incoming.traktId)) return false;
  if (base?.year && incoming?.year && String(base.year) !== String(incoming.year) && matchedKey?.startsWith("title:")) return false;
  return true;
}

function dedupeConsultations(items) {
  const list = Array.isArray(items) ? items : [];
  const kept = [];
  const keyIndex = new Map();
  list.forEach((item) => {
    const keys = mediaAliasKeys(item);
    const matched = keys
      .map((key) => ({ key, index: keyIndex.get(key) }))
      .find(({ key, index }) => Number.isInteger(index) && canMergeConsultations(kept[index], item, key));
    const prevIndex = matched?.index;
    if (Number.isInteger(prevIndex)) {
      kept[prevIndex] = mergeConsultationRecord(kept[prevIndex], item);
      mediaAliasKeys(kept[prevIndex]).forEach((key) => keyIndex.set(key, prevIndex));
      return;
    }
    kept.push(item);
    keys.forEach((key) => keyIndex.set(key, kept.length - 1));
  });
  return kept;
}

function syncConsultationStatusFromWatchCheckins(consultations, watchCheckins) {
  const records = (Array.isArray(watchCheckins) ? watchCheckins : []).filter(record => !record.traktHidden);
  return (Array.isArray(consultations) ? consultations : []).map((item) => {
    if (["暂停/弃剧", "已归档"].includes(item.status)) return item;
    const itemKeys = new Set(mediaAliasKeys(item));
    const related = records.filter((record) => {
      if (tmdbMediaType(record) !== tmdbMediaType(item)) return false;
      if (record.consultationId && item.id && String(record.consultationId) === String(item.id)) return true;
      if (record.tmdbId && item.tmdbId) return tmdbItemKey(record) === tmdbItemKey(item);
      if (record.traktId && item.traktId) return String(record.traktId) === String(item.traktId);
      if (record.consultationId || record.tmdbId || record.traktId || item.tmdbId || item.traktId) return false;
      return mediaAliasKeys(record).some((key) => itemKeys.has(key));
    });
    if (!related.length) return item;
    const hasCompletedRecord = related.some((record) => {
      return record.mode === "movie";
    });
    if (hasCompletedRecord) return { ...item, status: "看过的剧", updatedAt: Math.max(itemUpdatedAt(item), ...related.map(itemUpdatedAt)) || Date.now() };
    const knownSeasons = Array.isArray(item.seasons) ? item.seasons.filter((season) => Number(season?.seasonNumber) > 0) : [];
    const seasonRecords = related.filter((record) => record.mode === "season");
    const allKnownSeasonsComplete = knownSeasons.length > 0 && knownSeasons.every((season) => {
      const key = String(season.seasonNumber);
      const record = seasonRecords.find((entry) => String(entry.season) === key);
      const count = Math.max(
        Number(season.episodeCount) || 0,
        Number(item.seasonEpisodeCounts?.[key]) || 0,
        Number(record?.episodeCount) || 0,
      );
      const savedEpisodes = Array.isArray(item.seasonProgress?.[key]) ? item.seasonProgress[key] : [];
      const recordEpisodes = Array.isArray(record?.episodes) ? record.episodes : [];
      return hasCompleteEpisodeSet([...new Set([...savedEpisodes, ...recordEpisodes])], count, item.seasonEpisodeNumbers?.[key] || record?.episodeNumbers);
    });
    if (allKnownSeasonsComplete) return { ...item, status: "看过的剧", updatedAt: Math.max(itemUpdatedAt(item), ...related.map(itemUpdatedAt)) || Date.now() };
    if (seasonRecords.length || Object.keys(item.seasonProgress || {}).length) {
      return { ...item, status: "正在看", updatedAt: itemUpdatedAt(item) || Date.now() };
    }
    return item;
  });
}

function normalizeDeletedTmdbWatchlist(items = []) {
  const entries = new Map();
  (Array.isArray(items) ? items : []).forEach((entry) => {
    const tmdbId = String(entry?.tmdbId ?? entry ?? "").trim();
    if (!tmdbId) return;
    const mediaType = entry?.mediaType || entry?.tmdbMediaType || (entry?.type === "电影" ? "movie" : "tv");
    entries.set(`${mediaType}:${tmdbId}`, { tmdbId, mediaType });
  });
  return Array.from(entries.values());
}

function sanitizeConsultations(items) {
  return dedupeConsultations(items).filter((item) => !(item?.source === "TVMaze" && !item?.tmdbId));
}

function filterDeletedTmdbConsultations(items, deletedItems) {
  const deletedKeys = new Set(normalizeDeletedTmdbWatchlist(deletedItems).map((item) => `${item.mediaType}:${item.tmdbId}`));
  return sanitizeConsultations(items).filter((item) => !item?.tmdbId || !deletedKeys.has(`${tmdbMediaType(item)}:${item.tmdbId}`));
}

function mergeTmdbFields(item, fresh) {
  return {
    ...item,
    title: fresh.title || item.title,
    year: fresh.year || item.year,
    type: fresh.type || item.type,
    platform: fresh.platform || item.platform,
    tmdbId: fresh.tmdbId || item.tmdbId,
    tmdbMediaType: fresh.tmdbMediaType || item.tmdbMediaType,
    tmdbRating: fresh.tmdbRating ?? item.tmdbRating ?? "",
    posterUrl: fresh.posterUrl || item.posterUrl,
    summary: fresh.summary || fresh.overview || fresh.review || item.summary,
    summaryZh: fresh.summaryZh || item.summaryZh,
    nextAirDate: fresh.nextAirDate || item.nextAirDate || "",
    updateEpisodes: fresh.updateEpisodes || item.updateEpisodes || "",
    episodeSchedule: Array.isArray(fresh.episodeSchedule) ? fresh.episodeSchedule : item.episodeSchedule || [],
    totalEpisodes: fresh.totalEpisodes || item.totalEpisodes || "",
    seasons: Array.isArray(fresh.seasons) ? fresh.seasons : item.seasons || [],
    time: nowText(),
  };
}

function isDeletedTmdbItem(item) {
  if (!item?.tmdbId) return false;
  const saved = readStorage("deletedTmdbWatchlist", []);
  const itemKey = tmdbItemKey(item);
  return (Array.isArray(saved) ? saved : []).some((entry) => {
    if (entry && typeof entry === "object") {
      return `tmdb:${tmdbMediaType(entry)}:${entry.tmdbId}` === itemKey || String(entry.tmdbId) === String(item.tmdbId);
    }
    return String(entry) === String(item.tmdbId);
  });
}

function rememberDeletedTmdbId(item) {
  if (!item || !item.tmdbId) return;
  const mediaType = tmdbMediaType(item);
  const saved = readStorage("deletedTmdbWatchlist", []);
  writeStorage("deletedTmdbWatchlist", normalizeDeletedTmdbWatchlist([...saved, { tmdbId: item.tmdbId, mediaType }]));
}

function clearDeletedTmdbId(item) {
  if (!item || !item.tmdbId) return;
  const id = String(item.tmdbId);
  const mediaType = tmdbMediaType(item);
  const saved = readStorage("deletedTmdbWatchlist", []);
  writeStorage("deletedTmdbWatchlist", normalizeDeletedTmdbWatchlist((Array.isArray(saved) ? saved : []).filter((entry) => String(entry.tmdbId ?? entry) !== id || tmdbMediaType(entry) !== mediaType)));
}

function MarketBoard({ compact = false, onAssetsChange }) {
  const [quotes, setQuotes] = useState([]);
  const [status, setStatus] = useState("正在读取行情...");
  const [loading, setLoading] = useState(true);
  const [stockInput, setStockInput] = useState("");
  const [stockMarket, setStockMarket] = useState("a");
  const [draggingSymbol, setDraggingSymbol] = useState("");
  const dragSymbolRef = useRef("");
  const dragOrderRef = useRef([]);
  const quoteDragRef = useRef(null);
  const marketRequestRef = useRef(0);
  const [stockList, setStockList] = useState("assets");
  const stockListRef = useRef("assets");

  function savedStockList(name = stockListRef.current) {
    return normalizeSavedAssets(localStorage.getItem(key(name)), name === "assets" ? defaultAssets : "");
  }

  function stockCacheKey(name = stockListRef.current) {
    return name === "assets" ? "marketCache" : "watchMarketCache";
  }

  function switchStockList(name) {
    if (name === stockListRef.current) return;
    if (quoteDragRef.current) finishQuoteDrag({}, true);
    stockListRef.current = name;
    setStockList(name);
    setStockInput("");
    setQuotes([]);
    loadQuotes();
  }

  function applyQuotes(nextQuotes) {
    const quoteMap = new Map(nextQuotes.map(normalizeMarketQuote).map((quote) => [quote.symbol.toLowerCase(), quote]));
    const symbols = dragSymbolRef.current
      ? dragOrderRef.current.map((quote) => quote.symbol)
      : savedStockList().split(",");
    const ordered = symbols.map((symbol) => quoteMap.get(symbol.toLowerCase())).filter(Boolean);
    if (dragSymbolRef.current) dragOrderRef.current = ordered;
    setQuotes(ordered);
    return ordered;
  }

  async function loadQuotes(force = false) {
    const requestId = ++marketRequestRef.current;
    const listName = stockListRef.current;
    const cacheKey = stockCacheKey(listName);
    const savedAssets = localStorage.getItem(key(listName));
    const assets = savedStockList(listName);
    if (savedAssets !== assets) {
      try {
        localStorage.setItem(key(listName), assets);
        localStorage.removeItem(key(cacheKey));
      } catch {}
    }
    if (!assets) {
      setQuotes([]);
      setStatus(`暂无${listName === "assets" ? "自选股" : "观察股"}，添加后会显示在这里`);
      setLoading(false);
      return;
    }
    const cache = readStorage(cacheKey, null);
    if (!force && cache?.version === marketCacheVersion && Date.now() - cache.savedAt < marketRefreshInterval) {
      applyQuotes(cache.quotes || []);
      setStatus(`缓存行情 · ${nowText(new Date(cache.savedAt))}`);
      setLoading(false);
      return;
    }

    setLoading(true);
    setStatus(force ? "正在刷新行情..." : "正在读取行情...");
    try {
      const response = await fetch(`/api/market-quotes?symbols=${encodeURIComponent(assets)}`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "行情读取失败");
      if (requestId !== marketRequestRef.current) return;
      const nextQuotes = applyQuotes(Array.isArray(data.quotes) ? data.quotes : []);
      writeStorage(cacheKey, { version: marketCacheVersion, savedAt: Date.now(), quotes: nextQuotes });
      setStatus(`${data.warning || "行情已更新"} · ${nowText()}`);
    } catch {
      if (requestId !== marketRequestRef.current) return;
      if (cache?.quotes) {
        applyQuotes(cache.quotes);
        setStatus(`行情更新失败，显示上次数据 · ${nowText(new Date(cache.savedAt))}`);
      } else {
        setStatus("行情暂时不可用");
      }
    } finally {
      if (requestId === marketRequestRef.current) setLoading(false);
    }
  }

  function addStock(event) {
    event.preventDefault();
    const nextStock = normalizeStockSymbol(stockInput, stockMarket);
    if (!nextStock) {
      setStatus("请输入对应市场的股票代码，例如 A股 600584、港股 00700、美股 AAPL");
      return;
    }

    const current = savedStockList()
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    if (!current.some((item) => item.toLowerCase() === nextStock.toLowerCase())) {
      const next = [...current, nextStock].join(",");
      localStorage.setItem(key(stockListRef.current), next);
      localStorage.removeItem(key(stockCacheKey()));
      onAssetsChange?.(next, stockListRef.current);
      setStockInput("");
      setStatus(`已添加 ${nextStock}`);
      loadQuotes(true);
    } else {
      setStatus(`该股票已在${stockListRef.current === "assets" ? "自选股" : "观察股"}中`);
    }
  }

  function deleteStock(symbol) {
    const current = savedStockList()
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    const next = current.filter((item) => item.toLowerCase() !== String(symbol || "").toLowerCase()).join(",");
    localStorage.setItem(key(stockListRef.current), next);
    localStorage.removeItem(key(stockCacheKey()));
    onAssetsChange?.(next, stockListRef.current);
    applyQuotes(quotes);
    setStatus(`已删除 ${symbol}`);
    loadQuotes(true);
  }

  function moveStockToOtherList(symbol) {
    const target = stockListRef.current === "assets" ? "watchAssets" : "assets";
    const targetSymbols = savedStockList(target).split(",").filter(Boolean);
    if (!targetSymbols.some((item) => item.toLowerCase() === symbol.toLowerCase())) targetSymbols.push(symbol);
    const next = targetSymbols.join(",");
    localStorage.setItem(key(target), next);
    localStorage.removeItem(key(stockCacheKey(target)));
    onAssetsChange?.(next, target);
    deleteStock(symbol);
  }

  function persistQuoteOrder(nextQuotes) {
    const orderedSymbols = nextQuotes.map((quote) => quote.symbol);
    const orderedSet = new Set(orderedSymbols.map((symbol) => symbol.toLowerCase()));
    const savedSymbols = savedStockList()
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    let index = 0;
    const nextAssets = savedSymbols.map((symbol) => orderedSet.has(symbol.toLowerCase()) ? orderedSymbols[index++] : symbol).join(",");
    localStorage.setItem(key(stockListRef.current), nextAssets);
    const cache = readStorage(stockCacheKey(), null);
    if (cache?.quotes) writeStorage(stockCacheKey(), { ...cache, quotes: nextQuotes });
    onAssetsChange?.(nextAssets, stockListRef.current);
    setStatus(`已保存${stockListRef.current === "assets" ? "自选股" : "观察股"}顺序 · ${nowText()}`);
  }

  function reorderQuote(sourceSymbol, targetIndex) {
    const current = dragOrderRef.current;
    const sourceIndex = current.findIndex((quote) => quote.symbol === sourceSymbol);
    if (sourceIndex < 0 || sourceIndex === targetIndex) return;
    const next = [...current];
    const [moved] = next.splice(sourceIndex, 1);
    next.splice(targetIndex, 0, moved);
    dragOrderRef.current = next;
    setQuotes(next);
  }

  function startQuoteDrag(event, symbol) {
    if (event.button !== 0 || event.isPrimary === false || dragSymbolRef.current) return;
    const list = event.currentTarget.closest(".quote-list");
    const row = event.currentTarget.closest("[data-market-symbol]");
    const rect = row.getBoundingClientRect();
    let scrollElement = list.parentElement;
    while (scrollElement && !(scrollElement.scrollHeight > scrollElement.clientHeight && /auto|scroll/.test(getComputedStyle(scrollElement).overflowY))) scrollElement = scrollElement.parentElement;
    dragOrderRef.current = [...quotes];
    dragSymbolRef.current = symbol;
    quoteDragRef.current = { pointerId: event.pointerId, list, row, scrollElement: scrollElement || document.scrollingElement, initialSymbols: quotes.map((quote) => quote.symbol), startY: event.clientY, y: event.clientY, x: event.clientX, grabOffset: event.clientY - rect.top, offset: 0, active: false, frame: 0, lastFrame: 0 };
    list.setPointerCapture(event.pointerId);
  }

  function positionDraggedQuote() {
    const drag = quoteDragRef.current;
    if (!drag?.active) return;
    const rect = drag.row.getBoundingClientRect();
    const listRect = drag.list.getBoundingClientRect();
    const top = Math.max(listRect.top, Math.min(drag.y - drag.grabOffset, listRect.bottom - rect.height));
    drag.offset = top - (rect.top - drag.offset);
    drag.row.style.setProperty("--quote-drag-offset", `${drag.offset}px`);
  }

  function updateQuoteDrag() {
    const drag = quoteDragRef.current;
    if (!drag?.active) return;
    positionDraggedQuote();
    const rect = drag.row.getBoundingClientRect();
    const listRect = drag.list.getBoundingClientRect();
    if (drag.x < listRect.left - 40 || drag.x > listRect.right + 40) return;
    const center = drag.y - drag.grabOffset + rect.height / 2;
    const rows = [...drag.list.querySelectorAll("[data-market-symbol]")];
    const sourceIndex = rows.indexOf(drag.row);
    const targetIndex = rows.filter((row, index) => {
      if (row === drag.row) return false;
      const bounds = row.getBoundingClientRect();
      return center > bounds.top + bounds.height / 2 + (index < sourceIndex ? -4 : 4);
    }).length;
    reorderQuote(dragSymbolRef.current, targetIndex);
  }

  function scrollQuoteDrag(time) {
    const drag = quoteDragRef.current;
    if (!drag?.active) return;
    const scroll = drag.scrollElement;
    const bounds = scroll === document.scrollingElement ? { top: 0, bottom: window.innerHeight } : scroll.getBoundingClientRect();
    const header = document.querySelector(".phone-status")?.getBoundingClientRect();
    const bottomNav = document.querySelector(".bottom-nav")?.getBoundingClientRect();
    const top = Math.max(bounds.top, header?.bottom || 0);
    const bottom = Math.min(bounds.bottom, bottomNav?.height ? bottomNav.top : window.innerHeight, window.innerHeight);
    const speed = drag.y < top + 48 ? -Math.min(1, (top + 48 - drag.y) / 48) : drag.y > bottom - 48 ? Math.min(1, (drag.y - bottom + 48) / 48) : 0;
    const elapsed = drag.lastFrame ? Math.min(time - drag.lastFrame, 32) : 16;
    drag.lastFrame = time;
    scroll.scrollTop += speed * elapsed * .6;
    updateQuoteDrag();
    drag.frame = requestAnimationFrame(scrollQuoteDrag);
  }

  function moveDraggedQuote(event) {
    const drag = quoteDragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    drag.y = event.clientY;
    drag.x = event.clientX;
    if (!drag.active) {
      if (Math.abs(drag.y - drag.startY) < 6) return;
      drag.active = true;
      setDraggingSymbol(dragSymbolRef.current);
      drag.frame = requestAnimationFrame(scrollQuoteDrag);
    }
    event.preventDefault();
    updateQuoteDrag();
  }

  function finishQuoteDrag(event, cancelled = false) {
    const drag = quoteDragRef.current;
    if (!drag || (event.pointerId != null && event.pointerId !== drag.pointerId)) return;
    cancelAnimationFrame(drag.frame);
    drag.row.style.removeProperty("--quote-drag-offset");
    quoteDragRef.current = null;
    dragSymbolRef.current = "";
    setDraggingSymbol("");
    if (drag.list.hasPointerCapture(drag.pointerId)) drag.list.releasePointerCapture(drag.pointerId);
    if (cancelled) {
      const quoteMap = new Map(dragOrderRef.current.map((quote) => [quote.symbol, quote]));
      const restored = drag.initialSymbols.map((symbol) => quoteMap.get(symbol)).filter(Boolean);
      dragOrderRef.current = restored;
      setQuotes(restored);
      const cache = readStorage(stockCacheKey(), null);
      if (cache?.quotes) writeStorage(stockCacheKey(), { ...cache, quotes: restored });
      if (drag.active) setStatus("已取消移动，名单顺序未更改");
    } else if (drag.active && dragOrderRef.current.some((quote, index) => quote.symbol !== drag.initialSymbols[index])) {
      persistQuoteOrder(dragOrderRef.current);
    }
  }

  function moveQuoteWithKeyboard(symbol, direction) {
    if (quoteDragRef.current) return;
    const sourceIndex = quotes.findIndex((quote) => quote.symbol === symbol);
    const targetIndex = sourceIndex + direction;
    if (sourceIndex < 0 || targetIndex < 0 || targetIndex >= quotes.length) return;
    const next = [...quotes];
    [next[sourceIndex], next[targetIndex]] = [next[targetIndex], next[sourceIndex]];
    setQuotes(next);
    dragOrderRef.current = next;
    persistQuoteOrder(next);
  }

  useLayoutEffect(() => { positionDraggedQuote(); }, [quotes, draggingSymbol]);

  useEffect(() => {
    loadQuotes();
    const reloadLists = () => { if (quoteDragRef.current) finishQuoteDrag({}, true); setQuotes([]); loadQuotes(); };
    window.addEventListener("stock-lists-changed", reloadLists);
    const timer = setInterval(() => loadQuotes(true), marketRefreshInterval);
    return () => {
      clearInterval(timer);
      window.removeEventListener("stock-lists-changed", reloadLists);
      marketRequestRef.current += 1;
      if (quoteDragRef.current) cancelAnimationFrame(quoteDragRef.current.frame);
    };
  }, []);

  const risingCount = quotes.filter((quote) => quote.changePercent > 0).length;
  const fallingCount = quotes.filter((quote) => quote.changePercent < 0).length;
  const averageChange = quotes.length ? quotes.reduce((sum, quote) => sum + Number(quote.changePercent || 0), 0) / quotes.length : 0;
  const listLabel = stockList === "assets" ? "自选股" : "观察股";
  const otherListLabel = stockList === "assets" ? "观察股" : "自选股";

  return (
    <section className={compact ? "market-panel compact" : "market-panel"}>
      <div className="panel-head">
        <div>
          <h2>{compact ? "自选行情" : `${listLabel}行情`}</h2>
          <p aria-live="polite">{status}</p>
        </div>
        <button className="chip-button" type="button" disabled={loading} onClick={() => loadQuotes(true)}>{loading ? "更新中" : "刷新行情"}</button>
      </div>
      {!compact && (
        <div className="asset-status-tabs stock-list-tabs" role="group" aria-label="股票分类">
          {[["assets", "自选股"], ["watchAssets", "观察股"]].map(([name, label]) => (
            <button className={stockList === name ? "active" : ""} type="button" key={name} aria-pressed={stockList === name} onClick={() => switchStockList(name)}>{label}<span>{savedStockList(name).split(",").filter(Boolean).length}</span></button>
          ))}
        </div>
      )}
      {!compact && quotes.length > 0 && (
        <div className="market-breadth" aria-label={`${listLabel} ${quotes.length} 只，${risingCount} 只上涨，${fallingCount} 只下跌`}>
          <div><span>{listLabel}</span><strong>{quotes.length}</strong><small>只</small></div>
          <div><span>上涨 / 下跌</span><strong><b className="up">{risingCount}</b> / <b className="down">{fallingCount}</b></strong><small>平盘 {quotes.length - risingCount - fallingCount}</small></div>
          <div><span>平均涨跌</span><strong className={averageChange > 0 ? "up" : averageChange < 0 ? "down" : "flat"}>{averageChange > 0 ? "+" : ""}{averageChange.toFixed(2)}%</strong><small>当前名单</small></div>
        </div>
      )}
      {!compact && (
        <>
          <p className="market-refresh-note">每小时自动更新，也可手动刷新；拖动左侧把手调整顺序，靠近边缘自动滚动，松手保存。</p>
          <form className="market-add-form" onSubmit={addStock}>
            <WorkbenchSelect value={stockMarket} onChange={(event) => setStockMarket(event.target.value)} aria-label="股票类型">
              <option value="a">A股</option>
              <option value="hk">港股</option>
              <option value="us">美股</option>
            </WorkbenchSelect>
            <input aria-label={`添加${listLabel}的股票代码`} value={stockInput} onChange={(event) => setStockInput(event.target.value)} placeholder={stockMarket === "hk" ? "例如 00700" : stockMarket === "us" ? "例如 AAPL" : "例如 600584"} />
            <button className="chip-button" type="submit">添加{listLabel}</button>
          </form>
        </>
      )}
      {!compact && quotes.length > 0 && <StockPriceChart quotes={quotes} />}
      <div className="quote-list" onPointerMove={moveDraggedQuote} onPointerUp={finishQuoteDrag} onPointerCancel={(event) => finishQuoteDrag(event, true)} onLostPointerCapture={(event) => finishQuoteDrag(event, true)} onKeyDown={(event) => { if (event.key === "Escape" && quoteDragRef.current) { event.preventDefault(); finishQuoteDrag(event, true); } }}>
        {quotes.length === 0 && <p className="empty">{loading ? "正在读取行情…" : savedStockList() ? "暂未读取到行情，请点击刷新重试。" : compact ? "还没有自选股，可到股市页添加。" : `还没有${listLabel}，在上方输入股票代码即可添加。`}</p>}
        {quotes.map((quote) => {
          const changeClass = quote.changePercent > 0 ? "up" : quote.changePercent < 0 ? "down" : "flat";
          const sign = quote.changePercent > 0 ? "+" : "";
          return (
            <div className={`quote-row ${draggingSymbol === quote.symbol ? "dragging" : ""}`} data-market-symbol={quote.symbol} key={quote.symbol}>
              <div className={compact ? "quote-identity" : "quote-identity quote-identity-sortable"}>
                {!compact && (
                  <button
                    className="quote-drag-handle"
                    type="button"
                    title="拖动排序"
                    aria-label={`拖动调整 ${quote.name || quote.symbol} 的顺序，或使用上下方向键`}
                    aria-keyshortcuts="ArrowUp ArrowDown"
                    onKeyDown={(event) => {
                      if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                        event.preventDefault();
                        moveQuoteWithKeyboard(quote.symbol, event.key === "ArrowUp" ? -1 : 1);
                      }
                    }}
                    onPointerDown={(event) => startQuoteDrag(event, quote.symbol)}
                  >
                    <DragHandleIcon />
                  </button>
                )}
                <div className="quote-title">
                  <strong title={quote.name || quote.symbol}>{quote.name || quote.symbol}</strong>
                  <span className="quote-market">{quote.market || (quote.symbol.startsWith("sh") || quote.symbol.startsWith("sz") || quote.symbol.startsWith("bj") ? "A股" : "行情")}</span>
                </div>
                <span className="quote-source" title={`${quote.symbol.toUpperCase()} · ${quote.source || "行情"}`}>{quote.symbol.toUpperCase()} · {quote.source || "行情"}</span>
              </div>
              <div className="quote-price"><strong>{quote.currency || ""}{Number(quote.price || 0).toFixed(2)}</strong><span className={changeClass}>{sign}{Number(quote.change || 0).toFixed(2)} · {sign}{Number(quote.changePercent || 0).toFixed(2)}%</span></div>
              {!compact && (
                <div className="quote-metrics">
                  <span><small>今开</small><b>{Number.isFinite(Number(quote.open)) ? Number(quote.open).toFixed(2) : "--"}</b></span>
                  <span><small>最高</small><b>{Number.isFinite(Number(quote.high)) ? Number(quote.high).toFixed(2) : "--"}</b></span>
                  <span><small>最低</small><b>{Number.isFinite(Number(quote.low)) ? Number(quote.low).toFixed(2) : "--"}</b></span>
                  <span><small>成交额</small><b>{formatMarketAmount(quote.amount)}</b></span>
                  <span><small>换手</small><b>{Number.isFinite(Number(quote.turnoverRate)) ? `${Number(quote.turnoverRate).toFixed(2)}%` : "--"}</b></span>
                </div>
              )}
              {!compact && <div className="stock-row-actions market-delete">
                <button className="quote-delete stock-list-move" type="button" aria-label={`将 ${quote.name || quote.symbol} 移入${otherListLabel}`} onClick={() => moveStockToOtherList(quote.symbol)}>移入{otherListLabel}</button>
                <button className="quote-delete" type="button" aria-label={`从${listLabel}移除 ${quote.name || quote.symbol}`} onClick={() => deleteStock(quote.symbol)}>移除</button>
              </div>}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function indexLevelFromPrice(item, price) {
  if (!Number.isFinite(price) || price <= 0) return { level: "待更新", levelTone: "flat", note: "暂时没有拿到可用行情，先保留原观察口径。" };
  if (!item.highAbove && !item.midAbove) return { level: "观察", levelTone: "flat", note: item.lowNote };
  if (price >= item.highAbove) return { level: "高位", levelTone: "high", note: item.highNote };
  if (price >= item.midAbove) return { level: "中位", levelTone: "mid", note: item.midNote };
  return { level: "低位", levelTone: "low", note: item.lowNote };
}

function quoteNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function buildDynamicMarketSignal(market, fund) {
  const changePercent = quoteNumber(market?.changePercent ?? fund?.estimateRate);
  if (changePercent === null) {
    return { trend: "等待行情", trendTone: "flat", position: "区间未知", volatility: "波动未知", summary: "暂时没有足够数据，等待下次更新后再判断。" };
  }

  let trend = "窄幅震荡";
  let trendTone = "flat";
  if (changePercent >= 1.5) [trend, trendTone] = ["明显走强", "up"];
  else if (changePercent >= 0.3) [trend, trendTone] = ["震荡偏强", "up"];
  else if (changePercent <= -1.5) [trend, trendTone] = ["明显走弱", "down"];
  else if (changePercent <= -0.3) [trend, trendTone] = ["震荡偏弱", "down"];

  const price = quoteNumber(market?.price ?? fund?.estimate ?? fund?.nav);
  const high = quoteNumber(market?.high);
  const low = quoteNumber(market?.low);
  const previousClose = quoteNumber(market?.previousClose);
  const range = high !== null && low !== null ? high - low : null;
  const positionRatio = price !== null && range > 0 ? (price - low) / range : null;
  const position = positionRatio === null ? "区间待补充" : positionRatio >= 0.7 ? "日内高位" : positionRatio <= 0.3 ? "日内低位" : "日内中部";
  const amplitude = previousClose > 0 && range !== null ? Math.max(0, (range / previousClose) * 100) : Math.abs(changePercent);
  const volatility = amplitude >= 2 ? "波动较高" : amplitude >= 0.8 ? "波动正常" : "波动较低";

  let summary = `当前${trend}，${position}，${volatility}。`;
  if (trendTone === "up" && position === "日内高位") summary += "短线动能偏强，同时留意冲高后的回落。";
  else if (trendTone === "up") summary += "走势偏强，继续观察强度能否维持。";
  else if (trendTone === "down" && position === "日内低位") summary += "短线承压，重点观察能否止跌企稳。";
  else if (trendTone === "down") summary += "走势偏弱，关注下行压力是否扩大。";
  else summary += "方向尚未明确，等待价格脱离震荡区间。";
  return { trend, trendTone, position, volatility, summary };
}

function formatIndexPrice(item, market, fund) {
  if (fund) return `${Number(fund.estimate || fund.nav || 0).toFixed(4)}${Number.isFinite(Number(fund.estimateRate)) ? `（${Number(fund.estimateRate) > 0 ? "+" : ""}${Number(fund.estimateRate).toFixed(2)}%）` : ""}`;
  if (!market) return "--";
  const unit = item.id === "gold" ? "$" : "";
  return `${unit}${Number(market.price || 0).toFixed(2)}${Number.isFinite(Number(market.changePercent)) ? `（${Number(market.changePercent) > 0 ? "+" : ""}${Number(market.changePercent).toFixed(2)}%）` : ""}`;
}

function buildIndexTrackerRows(items, trackerData) {
  const markets = new Map((trackerData?.markets || []).map((item) => [item.symbol, item]));
  const funds = new Map((trackerData?.funds || []).map((item) => [item.code, item]));
  return items.map((item) => {
    const market = markets.get(item.marketSymbol);
    const fund = funds.get(item.fundCode);
    const levelPrice = Number(market?.price || fund?.estimate || fund?.nav || 0);
    const level = indexLevelFromPrice(item, levelPrice);
    const signal = buildDynamicMarketSignal(market, fund);
    const dynamicMetrics = [
      item.marketSymbol ? ["最新行情", formatIndexPrice(item, market, null)] : null,
      item.fundCode ? ["代理基金", formatIndexPrice(item, null, fund)] : null,
      ["更新时间", market?.updatedAt || fund?.estimateTime || fund?.navDate || "--"],
    ].filter(Boolean);
    return {
      ...item,
      ...level,
      signal,
      metrics: [...dynamicMetrics, ...item.metrics],
    };
  });
}

function normalizeIndexTrackerItems(items) {
  const list = Array.isArray(items) && items.length ? items : activeAccountId() === "test-workbench" ? [] : indexTrackerItems;
  return list.map((item, index) => ({
    ...item,
    id: item.id || `index-${index}-${Date.now()}`,
    name: String(item.name || "\u81ea\u5b9a\u4e49\u6307\u6570").trim(),
    tone: item.tone || ["gold", "blue", "green", "purple"][index % 4],
    highAbove: Number(item.highAbove || 0),
    midAbove: Number(item.midAbove || 0),
    metrics: Array.isArray(item.metrics) ? item.metrics : [],
    highNote: item.highNote || "\u8d85\u8fc7\u9ad8\u4f4d\u9608\u503c\uff0c\u5148\u89c2\u5bdf\u98ce\u9669\u548c\u56de\u64a4\u7a7a\u95f4\u3002",
    midNote: item.midNote || "\u8fdb\u5165\u4e2d\u4f4d\u89c2\u5bdf\u533a\uff0c\u9002\u5408\u7ed3\u5408\u4f30\u503c\u3001\u8d8b\u52bf\u548c\u4ed3\u4f4d\u8282\u594f\u7ee7\u7eed\u8ddf\u8e2a\u3002",
    lowNote: item.lowNote || "\u4f4e\u4e8e\u4e2d\u4f4d\u9608\u503c\uff0c\u9002\u5408\u91cd\u70b9\u89c2\u5bdf\u957f\u671f\u914d\u7f6e\u673a\u4f1a\u3002",
    source: item.source || (item.fundCode ? "\u5929\u5929\u57fa\u91d1" : "\u65b0\u6d6a\u8d22\u7ecf"),
    updatedAt: itemUpdatedAt(item),
  }));
}

function buildIndexTrackerUrl(items) {
  const marketSymbols = [...new Set(items.map((item) => item.marketSymbol).filter(Boolean))].join(",");
  const fundCodes = [...new Set(items.map((item) => item.fundCode).filter(Boolean))].join(",");
  const params = new URLSearchParams();
  if (marketSymbols) params.set("symbols", marketSymbols);
  if (fundCodes) params.set("funds", fundCodes);
  const query = params.toString();
  return query ? `/api/index-tracker?${query}` : "/api/index-tracker";
}

const defaultIndexTrackerDraft = {
  preset: "",
  kind: "market",
  name: "",
  code: "",
  midAbove: "",
  highAbove: "",
  note: "",
};

const indexTrackerPresets = [
  { label: "手动输入", value: "" },
  { label: "恒生科技", value: "hangseng-tech", kind: "fund", name: "恒生科技", code: "513180", midAbove: "0.62", highAbove: "0.78", note: "关注港股科技估值、汇率和场内溢价" },
  { label: "中概互联", value: "china-internet", kind: "fund", name: "中概互联", code: "513050", midAbove: "1.05", highAbove: "1.28", note: "关注互联网平台政策、美元流动性和场内溢价" },
  { label: "沪深300", value: "csi300", kind: "fund", name: "沪深300", code: "510300", midAbove: "4.2", highAbove: "4.8", note: "关注大盘核心资产估值和成交量变化" },
  { label: "中证500", value: "csi500", kind: "fund", name: "中证500", code: "510500", midAbove: "6.2", highAbove: "7.2", note: "关注中盘成长估值和市场风险偏好" },
  { label: "科创50", value: "star50", kind: "fund", name: "科创50", code: "588000", midAbove: "0.9", highAbove: "1.1", note: "关注半导体、硬科技景气度和估值分位" },
  { label: "创业板", value: "chinext", kind: "fund", name: "创业板", code: "159915", midAbove: "2.2", highAbove: "2.65", note: "关注新能源、医药和成长风格强弱" },
  { label: "道琼斯", value: "dow", kind: "market", name: "道琼斯", code: "gb_dji", midAbove: "39000", highAbove: "43000", note: "关注美股蓝筹、利率和美元指数变化" },
];

function IndexTrackerBoard({ onItemsChange }) {
  const [items, setItems] = useState(() => normalizeIndexTrackerItems(readStorage("indexTrackerItems", indexTrackerItems)));
  const [trackerData, setTrackerData] = useState(null);
  const [addOpen, setAddOpen] = useState(false);
  const [draft, setDraft] = useState(defaultIndexTrackerDraft);
  const [status, setStatus] = useState("正在读取指数追踪...");
  const itemsRef = useRef(items);
  const trackerRequestRef = useRef(0);

  async function loadTracker(force = false, targetItems = itemsRef.current) {
    const requestId = ++trackerRequestRef.current;
    const requestUrl = buildIndexTrackerUrl(targetItems);
    const saved = readStorage("indexTrackerCache", null);
    const hasPrices = saved?.data?.markets?.length || saved?.data?.funds?.length;
    const cache = hasPrices && saved.version === indexTrackerCacheVersion && saved.requestUrl === requestUrl ? saved : null;
    if (!force && cache && Date.now() - cache.savedAt < marketRefreshInterval) {
      setTrackerData(cache.data);
      setStatus(`缓存追踪 · ${nowText(new Date(cache.savedAt))}`);
      return;
    }

    setStatus(force ? "正在刷新指数追踪..." : "正在读取指数追踪...");
    try {
      const response = await fetch(requestUrl);
      const data = await response.json();
      const errors = Array.isArray(data?.errors) ? data.errors : [];
      if (requestId !== trackerRequestRef.current) return;
      const missingSymbols = new Set(targetItems.map((item) => item.marketSymbol).filter(Boolean));
      const missingCodes = new Set(targetItems.map((item) => item.fundCode).filter(Boolean));
      const markets = (data.markets || []).filter((quote) => missingSymbols.delete(quote.symbol));
      const funds = (data.funds || []).filter((quote) => missingCodes.delete(quote.code));
      if (!response.ok || (!markets.length && !funds.length)) throw new Error(errors[0] || "指数追踪读取失败");
      const partial = errors.length || missingSymbols.size || missingCodes.size;
      const previousMarkets = (cache?.data?.markets || []).filter((quote) => missingSymbols.has(quote.symbol));
      const previousFunds = (cache?.data?.funds || []).filter((quote) => missingCodes.has(quote.code));
      const next = { ...data, markets: [...markets, ...previousMarkets], funds: [...funds, ...previousFunds] };
      const savedAt = previousMarkets.length || previousFunds.length ? cache.savedAt : Date.now();
      setTrackerData(next);
      writeStorage("indexTrackerCache", { version: indexTrackerCacheVersion, requestUrl, savedAt, data: next });
      setStatus(`${partial ? "部分数据已更新" : "指数追踪已更新"} · ${nowText()}`);
    } catch {
      if (requestId !== trackerRequestRef.current) return;
      if (cache?.data) {
        setTrackerData(cache.data);
        setStatus(`追踪更新失败，显示上次数据 · ${nowText(new Date(cache.savedAt))}`);
      } else {
        setStatus("指数追踪暂时不可用");
      }
    }
  }

  useEffect(() => {
    loadTracker();
    const timer = setInterval(() => loadTracker(true, itemsRef.current), marketRefreshInterval);
    return () => {
      clearInterval(timer);
      trackerRequestRef.current += 1;
    };
  }, []);

  function saveIndexItems(nextItems) {
    const normalized = normalizeIndexTrackerItems(touchItems(nextItems));
    itemsRef.current = normalized;
    setItems(normalized);
    writeStorage("indexTrackerItems", normalized);
    localStorage.removeItem(key("indexTrackerCache"));
    onItemsChange?.(normalized);
    return normalized;
  }

  function updateDraft(name, value) {
    setDraft((current) => ({ ...current, [name]: value }));
  }

  function chooseIndexPreset(value) {
    const preset = indexTrackerPresets.find((item) => item.value === value);
    if (!preset || !preset.value) {
      setDraft({ ...defaultIndexTrackerDraft, preset: value });
      return;
    }
    setDraft({
      preset: preset.value,
      kind: preset.kind,
      name: preset.name,
      code: preset.code,
      midAbove: preset.midAbove,
      highAbove: preset.highAbove,
      note: preset.note,
    });
  }

  function addIndexItem(event) {
    event.preventDefault();
    const name = draft.name.trim();
    const code = draft.code.trim();
    if (!name || !code) return;

    const isFund = draft.kind === "fund";
    const nextItem = {
      id: crypto.randomUUID(),
      name,
      tone: ["gold", "blue", "green", "purple"][items.length % 4],
      marketSymbol: isFund ? "" : code,
      fundCode: isFund ? code : "",
      midAbove: Number(draft.midAbove || 0),
      highAbove: Number(draft.highAbove || 0),
      metrics: draft.note.trim() ? [["\u89c2\u5bdf\u5907\u6ce8", draft.note.trim()]] : [],
      highNote: "\u8d85\u8fc7\u9ad8\u4f4d\u9608\u503c\uff0c\u5148\u89c2\u5bdf\u98ce\u9669\u548c\u56de\u64a4\u7a7a\u95f4\u3002",
      midNote: "\u8fdb\u5165\u4e2d\u4f4d\u89c2\u5bdf\u533a\uff0c\u9002\u5408\u7ed3\u5408\u4f30\u503c\u3001\u8d8b\u52bf\u548c\u4ed3\u4f4d\u8282\u594f\u7ee7\u7eed\u8ddf\u8e2a\u3002",
      lowNote: "\u4f4e\u4e8e\u4e2d\u4f4d\u9608\u503c\uff0c\u9002\u5408\u91cd\u70b9\u89c2\u5bdf\u957f\u671f\u914d\u7f6e\u673a\u4f1a\u3002",
      source: isFund ? "\u5929\u5929\u57fa\u91d1" : "\u65b0\u6d6a\u8d22\u7ecf",
    };
    const nextItems = saveIndexItems([...items, nextItem]);
    setDraft(defaultIndexTrackerDraft);
    setAddOpen(false);
    loadTracker(true, nextItems);
  }

  function moveIndexItem(index, direction) {
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= items.length) return;
    const nextItems = [...items];
    [nextItems[index], nextItems[targetIndex]] = [nextItems[targetIndex], nextItems[index]];
    saveIndexItems(nextItems);
  }

  const rows = buildIndexTrackerRows(items, trackerData);

  return (
    <section className="market-panel index-panel">
      <div className="panel-head">
        <div>
          <h2>指数追踪面板</h2>
          <p>{status}</p>
          <button className="chip-button index-inline-action" type="button" onClick={() => setAddOpen((value) => !value)}>{addOpen ? "\u6536\u8d77" : "\u6dfb\u52a0\u89c2\u5bdf"}</button>
        </div>
        <button className="chip-button" type="button" onClick={() => loadTracker(true)}>刷新</button>
      </div>

      {addOpen && (
        <form className="index-add-form" onSubmit={addIndexItem}>
          <label className="index-add-wide">
            <span>常用指数</span>
            <WorkbenchSelect value={draft.preset} onChange={(event) => chooseIndexPreset(event.target.value)}>
              {indexTrackerPresets.map((preset) => (
                <option value={preset.value} key={preset.value || "custom"}>{preset.label}</option>
              ))}
            </WorkbenchSelect>
          </label>
          <label className="index-add-kind">
            <span>类型</span>
            <WorkbenchSelect value={draft.kind} onChange={(event) => updateDraft("kind", event.target.value)}>
              <option value="market">行情代码</option>
              <option value="fund">基金代码</option>
            </WorkbenchSelect>
          </label>
          <label>
            <span>名称</span>
            <input value={draft.name} onChange={(event) => updateDraft("name", event.target.value)} placeholder="例如：恒生科技" />
          </label>
          <label>
            <span>{draft.kind === "fund" ? "基金代码" : "行情代码"}</span>
            <input value={draft.code} onChange={(event) => updateDraft("code", event.target.value)} placeholder={draft.kind === "fund" ? "例如：513180" : "例如：gb_dji"} />
          </label>
          <label className="index-add-wide">
            <span>观察备注</span>
            <input value={draft.note} onChange={(event) => updateDraft("note", event.target.value)} placeholder="例如：关注溢价、估值分位或仓位节奏" />
          </label>
          <details className="index-add-advanced">
            <summary>高级判断</summary>
            <div>
              <label>
                <span>中位阈值</span>
                <input type="number" step="0.0001" value={draft.midAbove} onChange={(event) => updateDraft("midAbove", event.target.value)} placeholder="可不填" />
              </label>
              <label>
                <span>高位阈值</span>
                <input type="number" step="0.0001" value={draft.highAbove} onChange={(event) => updateDraft("highAbove", event.target.value)} placeholder="可不填" />
              </label>
            </div>
          </details>
          <button className="chip-button" type="submit">保存观察</button>
        </form>
      )}

      <div className="index-note">
        <strong>自动维护口径</strong>
        <span>行情和代理基金每小时自动更新，也可手动刷新；趋势、日内位置和波动状态根据最新行情动态计算，PE 分位等低频指标仍保留为手动判断口径。</span>
      </div>

      <div className="index-track-list">
        {rows.map((item, index) => (
          <article className={`index-track-card tone-${item.tone}`} key={item.id}>
            <div className="index-track-head">
              <div>
                <h3><span aria-hidden="true" />{item.name}</h3>
                <div className="index-track-metrics">
                  {item.metrics.map(([label, value]) => (
                    <p key={label}><b>{label}：</b>{value}</p>
                  ))}
                </div>
              </div>
              <div className="index-card-actions">
                <span className={`index-level ${item.levelTone}`}>{item.level}</span>
                <div className="index-move-actions" aria-label="\u8c03\u6574\u5361\u7247\u987a\u5e8f">
                  <button type="button" onClick={() => moveIndexItem(index, -1)} disabled={index === 0} aria-label={`${item.name}\u4e0a\u79fb`}>{"\u2191"}</button>
                  <button type="button" onClick={() => moveIndexItem(index, 1)} disabled={index === rows.length - 1} aria-label={`${item.name}\u4e0b\u79fb`}>{"\u2193"}</button>
                </div>
              </div>
            </div>
            <div className="index-signal-row" aria-label={`${item.name}动态状态`}>
              <span className={item.signal.trendTone}><b>趋势</b>{item.signal.trend}</span>
              <span><b>位置</b>{item.signal.position}</span>
              <span><b>波动</b>{item.signal.volatility}</span>
            </div>
            <p className="index-dynamic-note"><strong>动态观察：</strong>{item.signal.summary}</p>
            <p className="index-track-note">{item.note}</p>
            <small>数据来源：{item.source}</small>
          </article>
        ))}
      </div>
    </section>
  );
}

function normalizeFundCodes(value) {
  const fallback = activeAccountId() === "test-workbench" ? "" : defaultFundCodes;
  return String(value || fallback)
    .split(",")
    .map((item) => item.trim())
    .filter((item) => /^\d{6}$/.test(item))
    .join(",") || fallback;
}

function normalizeFundTrade(trade) {
  const amount = Number(trade?.amount || 0);
  const shares = Number(trade?.shares || 0);
  return {
    id: trade?.id || crypto.randomUUID(),
    type: trade?.type === "sell" ? "sell" : "buy",
    amount: Number.isFinite(amount) ? amount : 0,
    shares: Number.isFinite(shares) ? shares : 0,
    price: Number(trade?.price || 0) || 0,
    date: trade?.date || nowText(),
    note: String(trade?.note || "").trim(),
  };
}

function nullableNumber(value) {
  if (value === "" || value === null || value === undefined) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function normalizeFundPortfolio(items) {
  const list = Array.isArray(items) ? items : [];
  const merged = new Map();
  list.forEach((item) => {
    const code = String(item?.code || "").trim();
    if (!/^\d{6}$/.test(code)) return;
    const current = merged.get(code) || { id: item?.id || code, code, name: String(item?.name || "").trim(), trades: [] };
    current.name = current.name || String(item?.name || "").trim();
    current.trades = [...(current.trades || []), ...(Array.isArray(item?.trades) ? item.trades.map(normalizeFundTrade) : [])];
    current.alipayValue = nullableNumber(item?.alipayValue);
    current.alipayProfit = nullableNumber(item?.alipayProfit);
    current.alipayTodayProfit = nullableNumber(item?.alipayTodayProfit);
    current.alipayCalibratedAt = item?.alipayCalibratedAt || "";
    current.updatedAt = Math.max(itemUpdatedAt(current), itemUpdatedAt(item));
    merged.set(code, current);
  });
  return [...merged.values()].map((item) => ({ ...item, id: item.id || item.code }));
}

function buildFundPortfolioFromCodes(codes) {
  return normalizeFundCodes(codes)
    .split(",")
    .filter(Boolean)
    .map((code) => ({ id: code, code, name: "", trades: [], updatedAt: Date.now() }));
}

function getFundTradingStats(fund, entry) {
  const trades = Array.isArray(entry?.trades) ? entry.trades : [];
  const currentPrice = Number(fund?.estimate || fund?.nav || 0);
  const changeRate = Number(fund?.estimateRate || 0);
  let buyAmount = 0;
  let sellAmount = 0;
  let buyShares = 0;
  let sellShares = 0;

  trades.forEach((trade) => {
    const amount = Number(trade.amount || 0);
    const shares = Number(trade.shares || 0);
    if (trade.type === "sell") {
      sellAmount += amount;
      sellShares += shares;
    } else {
      buyAmount += amount;
      buyShares += shares;
    }
  });

  const shares = Math.max(0, buyShares - sellShares);
  const estimatedPositionValue = shares * currentPrice;
  const netInvested = Math.max(0, buyAmount - sellAmount);
  const alipayValue = nullableNumber(entry?.alipayValue);
  const alipayProfit = nullableNumber(entry?.alipayProfit);
  const alipayTodayProfit = nullableNumber(entry?.alipayTodayProfit);
  const hasAlipayCalibration = alipayValue !== null || alipayProfit !== null || alipayTodayProfit !== null;
  const positionValue = alipayValue ?? estimatedPositionValue;
  const todayProfit = alipayTodayProfit ?? (positionValue * changeRate / 100);
  const totalProfit = alipayProfit ?? (positionValue + sellAmount - buyAmount);
  const totalProfitRate = netInvested ? totalProfit / netInvested * 100 : 0;
  const avgCost = shares > 0 ? netInvested / shares : 0;
  return {
    shares,
    buyAmount,
    sellAmount,
    netInvested,
    positionValue,
    todayProfit,
    totalProfit,
    totalProfitRate,
    avgCost,
    currentPrice,
    hasAlipayCalibration,
    alipayCalibratedAt: entry?.alipayCalibratedAt || "",
  };
}

function mergeFundBoardData(quotes, portfolio) {
  const quoteMap = new Map((Array.isArray(quotes) ? quotes : []).map((quote) => [quote.code, quote]));
  return normalizeFundPortfolio(portfolio).map((entry) => {
    const fund = quoteMap.get(entry.code) || {
      code: entry.code,
      name: entry.name || entry.code,
      navDate: "",
      nav: 0,
      estimate: 0,
      estimateRate: 0,
      estimateTime: "",
      source: "天天基金",
    };
    return {
      ...fund,
      ...getFundTradingStats(fund, entry),
      tradeCount: entry.trades.length,
      code: entry.code,
      name: fund.name || entry.name || entry.code,
      trades: entry.trades,
    };
  });
}

function formatAmount(value) {
  return `¥${Number(value || 0).toFixed(2)}`;
}

function FundBoard({ onPortfolioChange }) {
  const [funds, setFunds] = useState([]);
  const [portfolio, setPortfolio] = useState([]);
  const [status, setStatus] = useState("正在读取基金持仓...");
  const [fundInput, setFundInput] = useState("");
  const [tradeMode, setTradeMode] = useState("buy");
  const [tradeCode, setTradeCode] = useState(defaultFundCodes.split(",")[0]);
  const [tradeAmount, setTradeAmount] = useState("");
  const [tradeShares, setTradeShares] = useState("");
  const [tradeProfit, setTradeProfit] = useState("");
  const [tradeNote, setTradeNote] = useState("");
  const fundRequestRef = useRef(0);

  const summary = useMemo(() => funds.reduce((acc, fund) => ({
    positionValue: acc.positionValue + Number(fund.positionValue || 0),
    todayProfit: acc.todayProfit + Number(fund.todayProfit || 0),
    totalProfit: acc.totalProfit + Number(fund.totalProfit || 0),
    netInvested: acc.netInvested + Number(fund.netInvested || 0),
    count: acc.count + 1,
  }), { positionValue: 0, todayProfit: 0, totalProfit: 0, netInvested: 0, count: 0 }), [funds]);

  const selectedFund = funds.find((item) => item.code === tradeCode) || funds[0] || null;

  function savePortfolio(nextPortfolio) {
    const normalized = normalizeFundPortfolio(touchItems(nextPortfolio));
    setPortfolio(normalized);
    writeStorage("fundPortfolio", normalized);
    const codes = normalized.map((item) => item.code).join(",");
    if (codes) {
      localStorage.setItem(key("fundCodes"), codes);
    } else {
      localStorage.removeItem(key("fundCodes"));
    }
    localStorage.removeItem(key("fundCache"));
    onPortfolioChange?.(normalized);
    return normalized;
  }

  async function loadFunds(force = false, portfolioOverride = null) {
    const requestId = ++fundRequestRef.current;
    const storedPortfolio = portfolioOverride || readStorage("fundPortfolio", null);
    const savedPortfolio = Array.isArray(storedPortfolio)
      ? normalizeFundPortfolio(storedPortfolio)
      : buildFundPortfolioFromCodes(localStorage.getItem(key("fundCodes")));
    if (portfolioOverride) {
      setPortfolio(savedPortfolio);
    } else if (!Array.isArray(storedPortfolio)) {
      savePortfolio(savedPortfolio);
    } else {
      setPortfolio(savedPortfolio);
    }

    const codes = savedPortfolio.map((item) => item.code).filter(Boolean).join(",");
    const saved = readStorage("fundCache", null);
    const cache = saved?.version === fundCacheVersion && saved.quotes?.length ? saved : null;
    if (!force && cache && Date.now() - cache.savedAt < marketRefreshInterval) {
      const nextFunds = mergeFundBoardData(cache.quotes || [], savedPortfolio);
      setFunds(nextFunds);
      setStatus(`缓存持仓 · ${nowText(new Date(cache.savedAt))}`);
      return;
    }

    setStatus(force ? "正在刷新基金持仓..." : "正在读取基金持仓...");
    try {
      if (!codes) {
        setFunds([]);
        setStatus("还没有基金持仓");
        return;
      }
      const response = await fetch(`/api/fund-quotes?codes=${encodeURIComponent(codes)}`);
      const data = await response.json();
      const quotes = Array.isArray(data.quotes) ? data.quotes : [];
      const errors = Array.isArray(data.errors) ? data.errors : [];
      if (!response.ok || !quotes.length) throw new Error(errors[0] || "基金估值读取失败");
      if (requestId !== fundRequestRef.current) return;
      const returnedCodes = new Set(quotes.map((quote) => quote.code));
      const heldCodes = new Set(savedPortfolio.map((item) => item.code));
      const previousQuotes = (cache?.quotes || []).filter((quote) => heldCodes.has(quote.code) && !returnedCodes.has(quote.code));
      const nextQuotes = [...quotes, ...previousQuotes];
      const nextFunds = mergeFundBoardData(nextQuotes, savedPortfolio);
      setFunds(nextFunds);
      writeStorage("fundCache", { version: fundCacheVersion, savedAt: previousQuotes.length && cache?.savedAt ? cache.savedAt : Date.now(), quotes: nextQuotes });
      setStatus(`${nextFunds.length ? (errors.length || previousQuotes.length ? "部分估值已更新" : "基金持仓已更新") : "还没有基金持仓"} · ${nowText()}`);
    } catch {
      if (requestId !== fundRequestRef.current) return;
      if (cache?.quotes) {
        setFunds(mergeFundBoardData(cache.quotes, savedPortfolio));
        setStatus(`估值更新失败，显示上次数据 · ${nowText(new Date(cache.savedAt))}`);
      } else {
        setStatus("基金持仓暂时不可用");
      }
    }
  }

  function addFund(event) {
    event.preventDefault();
    const nextFund = fundInput.trim();
    if (!/^\d{6}$/.test(nextFund)) {
      setStatus("请输入 6 位基金代码");
      return;
    }
    if (portfolio.some((item) => item.code === nextFund)) {
      setFundInput("");
      setTradeCode(nextFund);
      return;
    }
    const nextPortfolio = savePortfolio([...portfolio, { code: nextFund, name: "", trades: [] }]);
    setTradeCode(nextFund);
    setFundInput("");
    setStatus(`已添加 ${nextFund}`);
    loadFunds(true, nextPortfolio);
    return nextPortfolio;
  }

  function deleteFund(code) {
    const nextPortfolio = savePortfolio(portfolio.filter((item) => item.code !== code));
    setFunds((items) => items.filter((item) => item.code !== code));
    if (tradeCode === code) {
      setTradeCode(nextPortfolio[0]?.code || defaultFundCodes.split(",")[0]);
    }
    setStatus(`\u5df2\u5220\u9664 ${code}`);
    loadFunds(true, nextPortfolio);
  }

  function recordTrade(event) {
    event.preventDefault();
    const target = selectedFund;
    if (!target) {
      setStatus("先添加一个基金代码");
      return;
    }
    const price = Number(target.currentPrice || 0);
    if (!price && tradeMode !== "calibrate") {
      setStatus("当前基金没有可用净值");
      return;
    }
    const amountValue = Number(tradeAmount || 0);
    const sharesValue = Number(tradeShares || 0);
    const profitValue = Number(tradeProfit || 0);
    if (tradeMode === "calibrate") {
      if (!amountValue || !tradeProfit.trim() || !Number.isFinite(profitValue)) {
        setStatus("请填写支付宝当前市值和持有收益");
        return;
      }
      const nextPortfolio = portfolio.map((item) => item.code === target.code ? {
        ...item,
        name: item.name || target.name,
        alipayValue: amountValue,
        alipayProfit: profitValue,
        alipayTodayProfit: tradeShares.trim() && Number.isFinite(sharesValue) ? sharesValue : null,
        alipayCalibratedAt: nowText(),
      } : item);
      savePortfolio(nextPortfolio);
      setTradeAmount("");
      setTradeShares("");
      setTradeProfit("");
      setTradeNote("");
      setStatus(`已按支付宝校准 · ${target.code}`);
      loadFunds(true, nextPortfolio);
      return;
    }
    let shares = sharesValue > 0 ? sharesValue : (amountValue > 0 ? amountValue / price : 0);
    let amount = amountValue > 0 ? amountValue : shares * price;
    const currentHolding = Number(target.shares || 0);
    if (tradeMode === "import") {
      const positionValue = amountValue > 0 ? amountValue : sharesValue * price;
      shares = sharesValue > 0 ? sharesValue : (positionValue > 0 ? positionValue / price : 0);
      amount = positionValue - (Number.isFinite(profitValue) ? profitValue : 0);
      if (!shares || positionValue <= 0 || amount < 0) {
        setStatus("请填写当前市值、份额或已有收益");
        return;
      }
    }
    if (!shares && !amountValue) {
      setStatus("请填写金额或份额");
      return;
    }
    if (tradeMode === "sell") {
      if (currentHolding <= 0) {
        setStatus("当前没有可卖份额");
        return;
      }
      shares = Math.min(shares, currentHolding);
      amount = shares * price;
    }
    if (!shares || !amount) {
      setStatus("请填写金额或份额");
      return;
    }
    const nextPortfolio = portfolio.map((item) => {
      if (item.code !== target.code) return item;
      return {
        ...item,
        name: item.name || target.name,
        trades: [
          ...(item.trades || []),
          normalizeFundTrade({
            type: tradeMode === "import" ? "buy" : tradeMode,
            amount,
            shares,
            price,
            date: nowText(),
            note: tradeMode === "import" ? (tradeNote || "导入已有持仓") : tradeNote,
          }),
        ],
      };
    });
    savePortfolio(nextPortfolio);
    setTradeAmount("");
    setTradeShares("");
    setTradeProfit("");
    setTradeNote("");
    setStatus(`${tradeMode === "sell" ? "已记录卖出" : tradeMode === "import" ? "已导入持仓" : "已记录定投"} · ${target.code}`);
    loadFunds(true, nextPortfolio);
  }

  function openTrade(code, mode) {
    setTradeCode(code);
    setTradeMode(mode);
    setStatus(mode === "sell" ? "请输入卖出金额或份额" : mode === "import" ? "请输入已有持仓市值、份额和收益" : mode === "calibrate" ? "请输入支付宝当前市值和持有收益" : "请输入定投金额");
  }

  useEffect(() => {
    loadFunds();
    const timer = setInterval(() => loadFunds(true), marketRefreshInterval);
    return () => {
      clearInterval(timer);
      fundRequestRef.current += 1;
    };
  }, []);

  const tradeOptions = funds.length ? funds : portfolio.map((item) => ({
    code: item.code,
    name: item.name || item.code,
    currentPrice: 0,
  }));
  const fundMenuOptions = tradeOptions.length ? tradeOptions : [{ code: "", name: "暂无基金" }];

  return (
    <section className="market-panel fund-panel">
      <div className="panel-head">
        <div>
          <h2>基金持仓</h2>
          <p>{status}</p>
        </div>
        <button className="chip-button" type="button" onClick={() => loadFunds(true)}>刷新</button>
      </div>

      <div className="fund-summary fund-summary-wide">
        <div>
          <span>当前持仓</span>
          <strong>{formatAmount(summary.positionValue)}</strong>
          <small>{summary.count} 只基金</small>
        </div>
        <div>
          <span>今日收益</span>
          <strong className={summary.todayProfit > 0 ? "up" : summary.todayProfit < 0 ? "down" : "flat"}>{formatAmount(summary.todayProfit)}</strong>
          <small>按当前估值与昨日涨跌计算</small>
        </div>
        <div>
          <span>累计收益</span>
          <strong className={summary.totalProfit > 0 ? "up" : summary.totalProfit < 0 ? "down" : "flat"}>{formatAmount(summary.totalProfit)}</strong>
          <small>含卖出已实现收益</small>
        </div>
        <div>
          <span>累计投入</span>
          <strong>{formatAmount(summary.netInvested)}</strong>
          <small>买入 - 卖出</small>
        </div>
      </div>

      <form className="market-add-form fund-add-form" onSubmit={addFund}>
        <input value={fundInput} onChange={(event) => setFundInput(event.target.value)} placeholder="输入 6 位基金代码，例如 161725" inputMode="numeric" />
        <button className="chip-button" type="submit">添加自选</button>
      </form>

      <section className="fund-trade-panel">
        <div className="panel-head">
          <div>
            <h2>记录交易</h2>
            <p>定投加仓和卖出都记在这里，收益会自动回算。</p>
          </div>
          <div className="module-tabs market-tabs fund-mode-tabs" aria-label="基金交易模式">
            <button className={tradeMode === "buy" ? "active" : ""} type="button" onClick={() => setTradeMode("buy")}>定投</button>
            <button className={tradeMode === "import" ? "active" : ""} type="button" onClick={() => setTradeMode("import")}>导入</button>
            <button className={tradeMode === "calibrate" ? "active" : ""} type="button" onClick={() => setTradeMode("calibrate")}>校准</button>
            <button className={tradeMode === "sell" ? "active" : ""} type="button" onClick={() => setTradeMode("sell")}>卖出</button>
          </div>
        </div>
        <form className={`fund-trade-form ${tradeMode === "import" || tradeMode === "calibrate" ? "fund-trade-form-import" : ""}`} onSubmit={recordTrade}>
          <WorkbenchSelect className="fund-select-control" aria-label="选择交易基金" value={tradeCode} onChange={(event) => setTradeCode(event.target.value)} disabled={!tradeOptions.length}>
            {fundMenuOptions.map((item) => <option value={item.code} key={item.code || "empty-fund"}>{item.name || item.code}</option>)}
          </WorkbenchSelect>
          <input value={tradeAmount} onChange={(event) => setTradeAmount(event.target.value)} type="number" min="0" step="0.01" placeholder={tradeMode === "sell" ? "卖出金额，可不填" : tradeMode === "import" ? "当前持有市值（元）" : tradeMode === "calibrate" ? "支付宝当前市值" : "定投金额（元）"} />
          <input value={tradeShares} onChange={(event) => setTradeShares(event.target.value)} type="number" step="0.01" placeholder={tradeMode === "sell" ? "卖出份额，可不填" : tradeMode === "import" ? "当前持有份额" : tradeMode === "calibrate" ? "支付宝今日收益（可不填）" : "份额（可不填）"} />
          {(tradeMode === "import" || tradeMode === "calibrate") && <input value={tradeProfit} onChange={(event) => setTradeProfit(event.target.value)} type="number" step="0.01" placeholder={tradeMode === "calibrate" ? "支付宝持有收益" : "已有持有收益（元）"} />}
          <input value={tradeNote} onChange={(event) => setTradeNote(event.target.value)} placeholder="备注，例如 加仓 / 止盈 / 补仓" />
          <button className="chip-button" type="submit">{tradeMode === "sell" ? "记录卖出" : tradeMode === "import" ? "导入持仓" : tradeMode === "calibrate" ? "保存校准" : "记录定投"}</button>
        </form>
      </section>

      <div className="quote-list fund-list">
        {funds.length === 0 && <p className="empty">还没有基金持仓，先加一个基金代码，再记录定投或卖出。</p>}
        {funds.map((fund) => {
          const rate = Number(fund.estimateRate || 0);
          const changeClass = rate > 0 ? "up" : rate < 0 ? "down" : "flat";
          const todayClass = fund.todayProfit > 0 ? "up" : fund.todayProfit < 0 ? "down" : "flat";
          const profitClass = fund.totalProfit > 0 ? "up" : fund.totalProfit < 0 ? "down" : "flat";
          const shareRate = summary.positionValue ? (Number(fund.positionValue || 0) / summary.positionValue) * 100 : 0;
          return (
            <div className="quote-row fund-row" key={fund.code}>
              <div className="fund-row-top">
                <div>
                  <strong>{fund.name || fund.code}</strong>
                  <span>{fund.code} · 净值日 {fund.navDate || "--"} · {fund.tradeCount ? `${fund.tradeCount} 笔交易` : "未建仓"}</span>
                </div>
                <strong className="fund-value">{formatAmount(fund.positionValue)}</strong>
              </div>
              <div className="fund-metrics">
                <div>
                  <span>涨跌</span>
                  <strong className={changeClass}>{rate > 0 ? "+" : ""}{rate.toFixed(2)}%</strong>
                </div>
                <div>
                  <span>今日收益</span>
                  <strong className={todayClass}>{formatAmount(fund.todayProfit)}</strong>
                </div>
                <div>
                  <span>总收益</span>
                  <strong className={profitClass}>{formatAmount(fund.totalProfit)}</strong>
                </div>
                <div>
                  <span>占比</span>
                  <strong>{shareRate.toFixed(1)}%</strong>
                </div>
              </div>
              <div className="fund-row-bottom">
                <div className="fund-position-info">
                  <dl className="fund-position-details">
                    <div><dt>持有份额</dt><dd>{Number(fund.shares || 0).toFixed(2)}<span>份</span></dd></div>
                    <div><dt>投入金额</dt><dd>{formatAmount(fund.netInvested)}</dd></div>
                    <div><dt>参考净值</dt><dd>{Number(fund.currentPrice || 0).toFixed(4)}</dd></div>
                  </dl>
                  {fund.hasAlipayCalibration && <p className="fund-calibration-note">支付宝校准<span>{fund.alipayCalibratedAt || ""}</span></p>}
                </div>
                <div className="fund-actions">
                  <button className="quote-delete" type="button" onClick={() => openTrade(fund.code, "buy")}>定投</button>
                  <button className="quote-delete" type="button" onClick={() => openTrade(fund.code, "calibrate")}>校准</button>
                  <button className="quote-delete" type="button" onClick={() => openTrade(fund.code, "sell")}>卖出</button>
                  <button className="quote-delete" type="button" onClick={() => deleteFund(fund.code)}>删除</button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function itemMatchesQuery(item, query, fields) {
  const keyword = query.trim().toLowerCase();
  if (!keyword) return true;
  return fields
    .flatMap((field) => {
      const value = typeof field === "function" ? field(item) : item[field];
      return Array.isArray(value) ? value : [value];
    })
    .filter(Boolean)
    .some((value) => String(value).toLowerCase().includes(keyword));
}

function DailyArrangement({ view = "habits", habits, done, tasks, anniversaries, onAddHabit, onToggleHabit, onDeleteHabit, onAddTask, onToggleTask, onDeleteTask, onAddAnniversary, onSaveAnniversary, onDeleteAnniversary, onRestoreAnniversary, onRestoreDefaultHolidays, onUpdateAnniversaryIcon }) {
  const [anniversaryType, setAnniversaryType] = useState("countdown");
  const [anniversaryRepeat, setAnniversaryRepeat] = useState("once");
  const [anniversaryCalendarType, setAnniversaryCalendarType] = useState("solar");
  const [paydayHolidayAdvance, setPaydayHolidayAdvance] = useState(false);
  const [editingAnniversary, setEditingAnniversary] = useState(null);
  const [anniversaryFilter, setAnniversaryFilter] = useState("all");
  const [selectedAnniversaryIcon, setSelectedAnniversaryIcon] = useState("");
  const [editingAnniversaryIcon, setEditingAnniversaryIcon] = useState(null);
  const formIcon = anniversaryIcon({ type: anniversaryType, icon: selectedAnniversaryIcon });
  const anniversaryRepeatOptions = anniversaryType === "recurring"
    ? [["weekly", "每周"], ["monthly", "每月"], ["quarterly", "每季度"]]
    : [["once", "仅一次"], ["annual", "每年"]];
  const [taskLimit, setTaskLimit] = useState(8);
  const [lastChecked, setLastChecked] = useState(null);
  const unfinishedTasks = tasks.filter((task) => task.status !== "已完成");
  const sortedAnniversaries = [...anniversaries].sort((a, b) => (anniversaryMeta(a).nextDays ?? 99999) - (anniversaryMeta(b).nextDays ?? 99999));
  const archivedAnniversaries = sortedAnniversaries.filter(isAnniversaryArchived);
  const visibleAnniversaries = sortedAnniversaries.filter((item) => !isAnniversaryArchived(item));
  const filteredAnniversaries = visibleAnniversaries.filter((item) => anniversaryFilter === "all" || (isRecurringAnniversary(item) ? "recurring" : item.type || "memory") === anniversaryFilter);
  const isPastAnniversary = (item) => {
    const meta = anniversaryMeta(item);
    return meta.nextDays === null || (isRecurringAnniversary(item) ? false : (item.type || "memory") === "countdown" ? meta.nextDays < 0 : meta.thisYearPassed);
  };
  const upcomingAnniversaries = filteredAnniversaries.filter((item) => !isPastAnniversary(item));
  const pastAnniversaries = filteredAnniversaries.filter(isPastAnniversary);
  const featuredAnniversary = upcomingAnniversaries[0];
  const renderAnniversary = (item, featured = false, archived = false) => {
    const { meta, primary, secondary } = formatAnniversaryProgress(item);
    const type = item.type || "memory";
    const recurring = isRecurringAnniversary(item);
    const repeat = getAnniversaryRepeat(item);
    const typeInfo = anniversaryTypes.find((entry) => entry.id === (recurring ? "recurring" : type)) || anniversaryTypes[2];
    const icon = anniversaryIcon(item);
    const calendarLabel = item.calendarType === "lunar" ? "农历" : "公历";
    const payday = isPaydayAnniversary(item);
    const repeatLabel = isOfficialHolidayRecord(item) ? "" : ` · ${anniversaryRepeatLabel(repeat)}`;
    const targetDate = archived ? item.date : meta.nextDate || item.date;
    const timeline = archived || recurring ? null : anniversaryProgress(item, targetDate, todayKey());
    return (
      <article className={`daybook-entry${featured ? " daybook-featured" : ""}${archived ? " daybook-past" : ""}`} key={item.id}>
        <div className="daybook-entry-main">
            <button className="daybook-icon" type="button" aria-label={`更换${item.title}的图标`} aria-expanded={editingAnniversaryIcon === item.id} onClick={() => setEditingAnniversaryIcon(editingAnniversaryIcon === item.id ? null : item.id)}><img src={bundledAssetUrl(icon.image)} width="48" height="48" alt="" /></button>
          <div className="daybook-copy">
            <h3>{item.title}</h3>
            <time dateTime={targetDate}>{targetDate.replaceAll("-", ".")} · {new Date(`${targetDate}T00:00:00`).toLocaleDateString("zh-CN", { weekday: "long" })}</time>
            <p>{typeInfo.label} · {calendarLabel}{repeatLabel}{payday ? " · 节假日提前发薪" : ""}{secondary ? ` · ${secondary}` : ""}</p>
          </div>
          <div className="daybook-number" aria-label={primary}>
            {archived || meta.nextDays === null ? <b className="daybook-past-label">{primary}</b> : <><b>{meta.nextDays === 0 ? "今天" : meta.nextDays}</b><span>{meta.nextDays === 0 ? ["memorial", "qingming"].includes(icon.id) ? "留一份思念" : recurring ? "今天提醒" : "好日子就在此刻" : recurring ? "天后提醒" : "天后"}</span></>}
          </div>
        </div>
        {timeline && <div className="daybook-timeline"><div className="daybook-track" role="progressbar" aria-label={`${item.title}日期进度`} aria-valuenow={timeline.percent} aria-valuemin={0} aria-valuemax={100}><span style={{ transform: `scaleX(${timeline.percent / 100})` }} /></div>{featured && <div className="daybook-progress-copy"><span>已过 {timeline.elapsed}/{timeline.total} 天 · {timeline.percent}%</span><span>按自然日计算</span></div>}</div>}
        {featured && (recurring ? <div className="daybook-metrics"><div><strong>{anniversaryRepeatLabel(repeat)}</strong><span>提醒周期</span></div><div><strong>{targetDate.slice(5).replace("-", ".")}</strong><span>下次提醒</span></div><div><strong>{meta.nextDays === 0 ? "今天" : `${meta.nextDays} 天`}</strong><span>距提醒</span></div></div> : <div className="daybook-metrics"><div><strong>{timeline ? `${timeline.percent}%` : targetDate.slice(5).replace("-", ".")}</strong><span>{timeline ? "日期进度" : "目标日期"}</span></div><div><strong>{Math.floor(meta.nextDays / 7)} <small>周</small></strong><span>余 {meta.nextDays % 7} 天</span></div><div><strong>{meta.nextDays.toLocaleString()}</strong><span>剩余天数</span></div></div>)}
        <div className="daybook-entry-actions"><span>{featured ? ["memorial", "qingming"].includes(icon.id) ? "把思念，留给重要的人" : anniversaryMessage(item, meta.nextDays) : ""}</span><div className="daybook-entry-controls">{isAnniversaryArchived(item) && <button className="daybook-edit" type="button" onClick={() => onRestoreAnniversary(item.id)}>恢复</button>}<button className="daybook-edit" type="button" onClick={() => editAnniversary(item)}>编辑</button><button className="daybook-delete" type="button" aria-label={`删除${item.title}`} onClick={() => onDeleteAnniversary(item.id)}>删除</button></div></div>
        {editingAnniversaryIcon === item.id && <div className="daybook-inline-picker"><div className="daybook-picker-head"><strong>选择日子图标</strong><button type="button" onClick={() => setEditingAnniversaryIcon(null)}>收起</button></div><AnniversaryIconPicker value={icon.id} onChange={(iconId) => { onUpdateAnniversaryIcon(item.id, iconId); setEditingAnniversaryIcon(null); }} /></div>}
      </article>
    );
  };

  function resetAnniversaryForm() {
    setEditingAnniversary(null);
    setAnniversaryType("countdown");
    setAnniversaryRepeat("once");
    setAnniversaryCalendarType("solar");
    setPaydayHolidayAdvance(false);
    setSelectedAnniversaryIcon("");
  }

  function submitAnniversary(event) {
    const save = editingAnniversary ? onSaveAnniversary : onAddAnniversary;
    if (save(event, editingAnniversary?.id) === false) return;
    resetAnniversaryForm();
  }

  function editAnniversary(item) {
    setEditingAnniversary(item);
    setAnniversaryType(isRecurringAnniversary(item) ? "recurring" : item.type || "memory");
    setAnniversaryRepeat(getAnniversaryRepeat(item));
    setAnniversaryCalendarType(item.calendarType === "lunar" ? "lunar" : "solar");
    setPaydayHolidayAdvance(isPaydayAnniversary(item));
    setSelectedAnniversaryIcon(item.icon || "");
  }

  return (
    <section className="arrange-shell">
      {view === "habits" && (
      <section className="arrange-card">
        <div className="panel-head">
          <div>
            <h2>习惯打卡</h2>
            <p>{todayKey()} · {Object.values(done).filter(Boolean).length}/{habits.length} 已完成</p>
          </div>
        </div>
        <form className="quick-form" onSubmit={onAddHabit}>
          <input name="title" placeholder="新增打卡项目，例如 早睡、运动、复盘" required />
          <button type="submit">添加</button>
        </form>
        <div className="arrange-list">
          {habits.length === 0 && <p className="empty">还没有习惯，先加一个每天想坚持的小事。</p>}
          {habits.map((habit) => (
            <div className="habit-row" key={habit.id}>
              <label>
                <input type="checkbox" checked={Boolean(done[habit.id])} onChange={() => onToggleHabit(habit.id)} />
                <span>{habit.title}</span>
              </label>
              <button type="button" onClick={() => onDeleteHabit(habit.id)}>删除</button>
            </div>
          ))}
        </div>
      </section>
      )}

      {view === "tasks" && (
      <section className="arrange-card">
        <div className="panel-head">
          <div>
            <h2>计划安排</h2>
            <p>记录近期工作，完成后勾掉即可。</p>
          </div>
        </div>
        <details className="task-add" open={tasks.length === 0 ? true : undefined}>
          <summary>＋ 添加任务<SelectChevron /></summary>
          <form className="task-form" onSubmit={onAddTask}>
            <input name="title" placeholder="近期要处理的工作" required />
            <input name="note" placeholder="备注，可选" />
            <input name="reminderAt" type="datetime-local" aria-label="提醒时间，可选" />
            <button type="submit">添加任务</button>
          </form>
        </details>
        <div className="arrange-list">
          {unfinishedTasks.length === 0 && <p className="empty">暂无未完成任务。</p>}
          {unfinishedTasks.slice(0, taskLimit).map((task) => (
            <div className="task-row" key={task.id}>
              <label>
                <input type="checkbox" checked={task.status === "已完成"} onChange={() => { if (onToggleTask(task.id)) setLastChecked(task); }} />
                <span>{task.title}<small>{[task.note, task.date, task.reminderAt ? `提醒 ${task.reminderAt.replace("T", " ")}` : ""].filter(Boolean).join(" · ")}</small></span>
              </label>
              <button type="button" onClick={() => onDeleteTask(task.id)}>删除</button>
            </div>
          ))}
          {unfinishedTasks.length > taskLimit && <button type="button" className="chip-button" onClick={() => setTaskLimit(taskLimit + 8)}>显示更多 · 还有 {unfinishedTasks.length - taskLimit} 条</button>}
        </div>
        {lastChecked && tasks.some((task) => task.id === lastChecked.id && task.status === "已完成") && (
          <div className="task-undo" role="status"><span>已完成 · {lastChecked.title}</span>
            <button type="button" className="chip-button" onClick={() => { if (onToggleTask(lastChecked.id, lastChecked.status)) setLastChecked(null); }}>撤销</button>
          </div>
        )}
      </section>
      )}

      {view === "anniversaries" && (
      <section className="arrange-card daybook-board">
        <div className="panel-head">
          <div>
            <h2>岁时纪往</h2>
            <p>把值得期待的日子，认真记下来。</p>
          </div>
          <span className="daybook-total">共 {visibleAnniversaries.length} 个日子</span>
        </div>
        <details className="daybook-add" open={editingAnniversary || anniversaries.length === 0 ? true : undefined}>
          <summary><span>{editingAnniversary ? "编辑日子" : "＋ 添加日子"}</span><SelectChevron /></summary>
        <form className="anniversary-form" key={editingAnniversary?.id || "new-anniversary"} onSubmit={submitAnniversary}>
          <input name="title" defaultValue={editingAnniversary?.title || ""} placeholder="名称，例如 高考、结婚纪念、生日、春节" onChange={(event) => { if (/发薪|工资|薪水/.test(event.target.value)) setPaydayHolidayAdvance(true); }} required />
          <div className={`anniversary-fields${anniversaryType === "recurring" ? " recurring" : ""}`}>
            {anniversaryType === "recurring" ? <label className="anniversary-first-date">首次提醒日期<input name="date" type="date" defaultValue={editingAnniversary?.date || ""} required /><small>从这一天开始，按所选周期重复提醒。</small></label> : <input name="date" type="date" defaultValue={editingAnniversary?.date || ""} aria-label="目标日期" required />}
            <WorkbenchSelect
              name="type"
              value={anniversaryType}
              onChange={(event) => {
                const nextType = event.target.value;
                setAnniversaryType(nextType);
                if (nextType === "countdown") setAnniversaryRepeat("once");
                else if (nextType === "recurring") {
                  setAnniversaryRepeat("monthly");
                  setAnniversaryCalendarType("solar");
                } else setAnniversaryRepeat("annual");
              }}
              className="anniversary-type-menu"
              aria-label="选择纪念日类型"
            >{anniversaryTypes.map((type) => <option value={type.id} key={type.id}>{type.label}</option>)}</WorkbenchSelect>
            {anniversaryType === "recurring" ? <><input type="hidden" name="calendarType" value="solar" /><span className="anniversary-cycle-calendar">公历周期</span></> : <WorkbenchSelect
              name="calendarType"
              value={anniversaryCalendarType}
              onChange={(event) => {
                const nextCalendarType = event.target.value;
                setAnniversaryCalendarType(nextCalendarType);
                if (nextCalendarType === "lunar" && !["once", "annual"].includes(anniversaryRepeat)) setAnniversaryRepeat("annual");
              }}
              className="anniversary-calendar-menu"
              aria-label="选择日历类型"
            ><option value="solar">公历</option><option value="lunar">农历</option></WorkbenchSelect>}
            {anniversaryType !== "countdown" && <fieldset className="anniversary-repeat-control">
              <legend>{anniversaryType === "recurring" ? "提醒频率" : "重复周期"}</legend>
              <input type="hidden" name="repeat" value={anniversaryRepeat} />
              <div className={`anniversary-repeat-options${anniversaryType === "recurring" ? " recurring" : ""}`} role="radiogroup" aria-label={anniversaryType === "recurring" ? "选择提醒频率" : "选择重复周期"}>
                {anniversaryRepeatOptions.map(([value, label]) => <button key={value} type="button" role="radio" aria-checked={anniversaryRepeat === value} onClick={() => setAnniversaryRepeat(value)}>{label}</button>)}
              </div>
            </fieldset>}
            {anniversaryType === "recurring" && anniversaryRepeat === "monthly" && <label className="anniversary-payday-option">
              <input type="hidden" name="holidayAdvance" value="none" />
              <input type="checkbox" name="holidayAdvance" value="before-workday" checked={paydayHolidayAdvance} onChange={(event) => setPaydayHolidayAdvance(event.target.checked)} />
              <span>避开节假日</span>
            </label>}
          </div>
          {anniversaryType === "countdown" && <label className="daybook-start-date">倒数起始日期<input name="startDate" type="date" defaultValue={editingAnniversary?.startDate || todayKey()} onInput={(event) => event.currentTarget.setCustomValidity("")} required /><small>用于计算已过天数和日期进度</small></label>}
          <input type="hidden" name="icon" value={formIcon.id} />
          <details className="daybook-form-icons">
            <summary><span><img src={bundledAssetUrl(formIcon.image)} width="32" height="32" alt="" />日子图标 · {formIcon.label}</span><span>更换 <SelectChevron /></span></summary>
            <AnniversaryIconPicker value={formIcon.id} onChange={setSelectedAnniversaryIcon} />
          </details>
          <div className="daybook-form-actions"><button type="submit">{editingAnniversary ? "保存修改" : "添加日子"}</button>{editingAnniversary && <button className="daybook-form-cancel" type="button" onClick={resetAnniversaryForm}>取消</button>}</div>
        </form>
        </details>
        <button className="daybook-restore-defaults" type="button" onClick={onRestoreDefaultHolidays}>恢复默认节日</button>
        <div className="daybook-filters" role="group" aria-label="筛选纪念日">
          {[{ id: "all", label: "全部日子", icon: "thiings:notebook-223yak" }, ...anniversaryTypes].map((type) => (
            <button key={type.id} type="button" aria-pressed={anniversaryFilter === type.id} onClick={() => setAnniversaryFilter(type.id)}><img className="daybook-filter-icon" src={bundledAssetUrl(thiingsIconByKey[type.icon])} width="24" height="24" alt="" />{type.label}<span>{visibleAnniversaries.filter((item) => type.id === "all" || (isRecurringAnniversary(item) ? "recurring" : item.type || "memory") === type.id).length}</span></button>
          ))}
        </div>
        <div className="daybook-events">
          {featuredAnniversary && renderAnniversary(featuredAnniversary, true)}
          {upcomingAnniversaries.slice(1).map((item) => renderAnniversary(item))}
          {upcomingAnniversaries.length === 0 && <p className="daybook-empty">{visibleAnniversaries.length === 0 ? archivedAnniversaries.length === 0 ? "还没有记录，添加一个值得期待的日子吧。" : "暂时没有待到的日子，已归档记录收在下方。" : filteredAnniversaries.length === 0 ? "还没有这类日子，可以在上方添加。" : "暂时没有未到的日子，已过记录收在下方。"}</p>}
          {pastAnniversaries.length > 0 && <details className="daybook-archive"><summary><span>已过日子 <b>{pastAnniversaries.length}</b></span><span className="daybook-archive-toggle">查看记录 <SelectChevron /></span></summary><div className="daybook-events">{pastAnniversaries.map((item) => renderAnniversary(item, false, true))}</div></details>}
          {archivedAnniversaries.length > 0 && <details className="daybook-archive"><summary><span>已归档节日 <b>{archivedAnniversaries.length}</b></span><span className="daybook-archive-toggle">查看并恢复 <SelectChevron /></span></summary><div className="daybook-events">{archivedAnniversaries.map((item) => renderAnniversary(item, false, true))}</div></details>}
        </div>

      </section>
      )}
    </section>
  );
}

function NoteForm({ onSave, editing, onCancel }) {
  const item = editing?.kind === "note" ? editing.item : null;
  const [status, setStatus] = useState("");

  function submit(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const title = String(data.get("title") || "").trim();
    if (!title) return;
    try { onSave({
      id: item?.id || crypto.randomUUID(),
      date: String(data.get("date") || getItemDate(item)),
      type: String(data.get("type") || "life"),
      title,
      content: String(data.get("content") || ""),
      mood: String(data.get("mood") || ""),
      tags: splitTags(data.get("tags")),
      time: item?.time || nowText(),
    }); } catch { setStatus("保存失败，内容已保留，请重试。"); return; }
    event.currentTarget.reset();
    setStatus("已保存到想法笔记");
    onCancel?.();
  }

  return (
    <section className="panel note-editor" id="note-editor">
      <div className="panel-head">
        <h2>{item ? "编辑记录" : "快速记录"}</h2>
        {item && <button className="chip-button" type="button" onClick={onCancel}>取消编辑</button>}
      </div>
      <form className="stack-form" onSubmit={submit}>
        <label className="note-field"><span>标题</span><input name="title" defaultValue={item?.title || ""} placeholder="这条记录的标题" required /></label>
        <div className="inline-fields">
          <label className="note-field"><span>日期</span><input name="date" type="date" defaultValue={getItemDate(item)} /></label>
          <label className="note-field"><span>类型</span><WorkbenchSelect name="type" defaultValue={item?.type || "life"}>{noteTypes.map((item) => <option value={item.value} key={item.value}>{item.label}</option>)}</WorkbenchSelect></label>
        </div>
        <label className="note-field"><span>心情 · 选填</span><input name="mood" defaultValue={item?.mood || ""} placeholder="此刻的心情" /></label>
        <label className="note-field"><span>标签 · 选填</span><input name="tags" defaultValue={(item?.tags || []).join(",")} placeholder="用逗号分隔" /></label>
        <label className="note-field"><span>内容 · 选填</span><textarea name="content" rows="5" defaultValue={item?.content || ""} placeholder="写下生活、饮食、复盘、灵感或树洞内容" /></label>
        <button type="submit">{item ? "保存修改" : "保存记录"}</button>
        <p className={`note-save-status ${status.startsWith("已保存") ? "saved" : ""}`} role="status">{status}</p>
      </form>
    </section>
  );
}

function NoteList({ notes, onDelete, onEdit, onNew }) {
  const [query, setQuery] = useState("");
  const [type, setType] = useState("all");
  const [limit, setLimit] = useState(20);
  const filteredNotes = notes.filter((note) =>
    (type === "all" || note.type === type) &&
    itemMatchesQuery(note, query, ["title", "content", "mood", "tags", "date", noteTypeLabel]),
  );

  return (
    <section className="panel notes-list-panel">
      <div className="panel-head"><div><h2>记录列表</h2><p>{filteredNotes.length}/{notes.length} 条</p></div><button type="button" className="chip-button note-new-button" onClick={onNew}>＋ 写一条</button></div>
      <div className="filter-panel">
        <input type="search" aria-label="搜索笔记" value={query} onChange={(event) => { setQuery(event.target.value); setLimit(20); }} placeholder="搜索标题、内容、标签" />
        <WorkbenchSelect value={type} onChange={(event) => { setType(event.target.value); setLimit(20); }}>
          <option value="all">全部类型</option>
          {noteTypes.map((item) => <option value={item.value} key={item.value}>{item.label}</option>)}
        </WorkbenchSelect>
      </div>
      <div className="record-list">
        {notes.length === 0 && <p className="empty">还没有记录，先写一条。</p>}
        {notes.length > 0 && filteredNotes.length === 0 && <p className="empty">没有匹配的记录。</p>}
        {filteredNotes.slice(0, limit).map((note) => (
          <article className="record note-record" key={note.id}>
            <details className="note-disclosure">
              <summary><span className="record-head"><strong>{note.title}</strong><span>{note.date}</span></span>{note.content && <span className="note-preview">{note.content}</span>}<span className="note-expand-label"><span className="note-expand">展开记录</span><span className="note-collapse">收起记录</span><SelectChevron /></span></summary>
              {note.content && <p className="note-full-content">{note.content}</p>}
              <div className="record-actions">
              <button type="button" onClick={() => onEdit(note)}>编辑</button>
              <button type="button" onClick={() => onDelete(note.id)}>删除</button>
              </div>
            </details>
            <div className="note-metadata"><span>{noteTypeLabel(note.type)}</span>{note.mood && <span>{note.mood}</span>}{(note.tags || []).slice(0, 2).map((tag, index) => <span key={index}>{tag}</span>)}{note.tags?.length > 2 && <details className="note-extra-tags"><summary><span className="note-tags-expand">+{note.tags.length - 2}</span><span className="note-tags-collapse">收起标签</span></summary><div>{note.tags.slice(2).map((tag, index) => <span key={index}>{tag}</span>)}</div></details>}</div>
          </article>
        ))}
        {filteredNotes.length > limit && <button type="button" className="chip-button" onClick={() => setLimit(limit + 20)}>显示更多 · 还有 {filteredNotes.length - limit} 条</button>}
      </div>
    </section>
  );
}

function dedupeWatchCheckins(items) {
  const seen = new Set();
  return (Array.isArray(items) ? items : []).filter((record) => {
    const kind = record.tmdbMediaType || (record.type === "电影" ? "movie" : "tv");
    const identity = record.consultationId || (record.tmdbId ? `tmdb:${kind}:${record.tmdbId}` : record.traktId ? `trakt:${kind}:${record.traktId}` : `title:${kind}:${String(record.title || "").trim().toLowerCase()}`);
    if (record.mode === "season" && (record.consultationId || record.tmdbId || record.title) && record.season) {
      const key = ["season", identity, String(record.season)].join("|");
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }
    const episode = record.type === "电影" ? "movie" : String(record.episode || "");
    const date = record.date || "";
    const keys = [[identity, episode, date].join("|")];
    if (!keys.length) return true;
    if (keys.some((key) => seen.has(key))) return false;
    keys.forEach((key) => seen.add(key));
    return true;
  });
}

function watchCheckinIdentity(record) {
  if (record?.mode === "season" && (record.consultationId || record.tmdbId || record.title) && record.season) {
    const identity = record.consultationId || `${record.tmdbId || ""}:${String(record.title || "").trim().toLowerCase()}`;
    return ["season", identity, String(record.season)].join("|");
  }
  if (record?.consultationId) return ["legacy", String(record.consultationId), record.type === "电影" ? "movie" : String(record.episode || ""), record.date || ""].join("|");
  return ["legacy", String(record?.title || "").trim().toLowerCase(), record?.type === "电影" ? "movie" : String(record?.episode || ""), record?.date || ""].join("|");
}

function upsertWatchCheckin(records, record) {
  const identity = watchCheckinIdentity(record);
  return dedupeWatchCheckins([
    ...(Array.isArray(records) ? records : []).filter((entry) => watchCheckinIdentity(entry) !== identity),
    record,
  ]);
}

function dayUpdateSummary(updates) {
  const shows = countUniqueWatchItems(updates);
  return {
    shows,
    episodes: updates.length,
    level: shows > 4 ? "high" : shows > 1 ? "medium" : shows === 1 ? "low" : "none",
  };
}

function mediaAirText(item) {
  if (item?.scheduleDate) return `${item.scheduleDate.slice(5).replace("-", "月")}日放送排期`;
  if (!item?.airDate) return "播出日期待定";
  const [, month, day] = String(item.airDate).split("-");
  if (!month || !day) return item.airDate;
  return `${Number(month)}月${Number(day)}日 ${item.type === "电影" ? "上映" : "播出"}`;
}

const assetIconImageMap = {
  "thiings:badminton-racket": "/assets-icons/thiings/sport/badminton-racket.webp", "thiings:medicine-bottle": "/assets-icons/thiings/health/medicine-bottle.webp",
  smartphone: "/assets-icons/thiings/digital/smartphone.webp", laptop: "/assets-icons/thiings/digital/laptop.webp", monitor: "/assets-icons/thiings/digital/smart-display.webp", keyboard: "/assets-icons/thiings/digital/keyboard.webp", mouse: "/assets-icons/thiings/digital/desktop-computer-mouse.webp",
  headphones: "/assets-icons/thiings/digital/headphones.webp", camera: "/assets-icons/thiings/digital/camera.webp", tv: "/assets-icons/thiings/digital/smart-tv.webp", gamepad: "/assets-icons/thiings/leisure/game-controller.webp", watch: "/assets-icons/thiings/digital/wristwatch.webp",
  cpu: "/assets-icons/thiings/digital/cpu.webp", harddrive: "/assets-icons/thiings/digital/hard-drive.webp", printer: "/assets-icons/thiings/digital/desktop-printer.webp", speaker: "/assets-icons/thiings/digital/portable-speaker.webp", battery: "/assets-icons/thiings/digital/battery.webp",
  house: "/assets-icons/thiings/home/house.webp", key: "/assets-icons/thiings/home/key.webp", lamp: "/assets-icons/thiings/home/lamp.webp", sofa: "/assets-icons/thiings/home/sofa.webp", washing: "/assets-icons/thiings/home/washing-machine.webp",
  cart: "/assets-icons/thiings/home/shopping-basket.webp", backpack: "/assets-icons/thiings/fashion/backpack.webp", scissors: "/assets-icons/thiings/leisure/scissors.webp", droplets: "/assets-icons/thiings/food/water-bottle-1.webp", trash: "/assets-icons/thiings/home/trash-can.webp",
  snowflake: "/assets-icons/thiings/outdoor/snowflake.webp", umbrella: "/assets-icons/thiings/fashion/umbrella-kpw0ub.webp", sun: "/assets-icons/thiings/outdoor/sun.webp", flame: "/assets-icons/thiings/outdoor/flame.webp", sparkles: "/assets-icons/thiings/finance/jewellery.webp",
  coffee: "/assets-icons/thiings/food/coffee.webp", cup: "/assets-icons/thiings/food/mug.webp", wine: "/assets-icons/thiings/food/wine-bottle.webp", beer: "/assets-icons/thiings/food/beer-bottle.webp", milk: "/assets-icons/thiings/food/milk.webp",
  utensils: "/assets-icons/thiings/food/fork.webp", pizza: "/assets-icons/thiings/food/pizza.webp", chef: "/assets-icons/thiings/food/chef.webp", croissant: "/assets-icons/thiings/food/croissant.webp", apple: "/assets-icons/thiings/food/apple.webp",
  shirt: "/assets-icons/thiings/fashion/t-shirt.webp", footprints: "/assets-icons/thiings/fashion/shoes.webp", glasses: "/assets-icons/thiings/fashion/glasses.webp", diamond: "/assets-icons/thiings/finance/jewellery.webp", shoppingbag: "/assets-icons/thiings/fashion/handbag.webp",
  car: "/assets-icons/thiings/sport/car.webp", bike: "/assets-icons/thiings/sport/bicycle.webp", plane: "/assets-icons/thiings/sport/airplane.webp", train: "/assets-icons/thiings/sport/train.webp", dumbbell: "/assets-icons/thiings/sport/dumbbell.webp",
  trophy: "/assets-icons/thiings/sport/trophy.webp", tent: "/assets-icons/thiings/sport/tent.webp", waves: "/assets-icons/thiings/sport/swimming.webp", mountain: "/assets-icons/thiings/outdoor/mountain.webp", sailboat: "/assets-icons/thiings/sport/sailboat.webp",
  package: "/assets-icons/thiings/home/box.webp",
};

const subscriptionIconCategories = [{
  id: "subscribe",
  label: "订阅服务",
  icons: [
    "thiings-subscribe:credit-card",
    "thiings-subscribe:sim-card",
    "thiings-subscribe:borg-ui",
    "thiings-subscribe:115-life",
    "thiings-subscribe:115-desktop",
    "thiings-subscribe:jingdong",
    "thiings-subscribe:sams-club",
    "thiings-subscribe:bilibili",
    "thiings-subscribe:youtube",
    "thiings-subscribe:netflix",
    "thiings-subscribe:disney-plus",
    "thiings-subscribe:apple-tv",
    "thiings-subscribe:emby",
    "thiings-subscribe:infuse",
    "thiings-subscribe:netease-music",
    "thiings-subscribe:reading",
    "thiings-subscribe:openai",
    "thiings-subscribe:anthropic",
    "thiings-subscribe:deepseek",
    "thiings-subscribe:quark-drive",
    "thiings-subscribe:clash",
    "thiings-subscribe:clouddrive",
    "thiings-subscribe:book",
    "thiings-subscribe:goodshort-short-dramas-hub",
    "thiings-subscribe:amazon-prime-video",
    "thiings-subscribe:hbo-max-programas-e-filmes",
    "thiings-subscribe:tencent-video",
    "thiings-subscribe:iqiyi",
    "thiings-subscribe:youku",
    "thiings-subscribe:douyin",
  ],
}];
const subscriptionIconByKey = new Map(subscriptionIconCategories.flatMap((category) => category.icons.map((icon) => [icon, `/assets-icons/thiings/subscribe/${icon.replace("thiings-subscribe:", "")}.webp`])));

function assetIconSource(name) {
  return subscriptionIconByKey.get(name) || thiingsIconByKey[name] || thiingsIconByKey[`thiings:${name}`] || assetIconImageMap[name];
}

function AssetIcon({ name, size = 20 }) {
  const [err, setErr] = useState(false);
  const src = assetIconSource(name);
  useEffect(() => setErr(false), [name]);
  if (!src || err) {
    return (
      <svg className="asset-icon-fallback" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-label="物品图标暂不可用" role="img">
        <path d="m3 7 9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4M12 11v10M7.5 5l9 4" />
      </svg>
    );
  }
  return <img className="asset-icon-img" src={bundledAssetUrl(src)} width={size} height={size} alt="" loading="eager" decoding="async" onError={() => setErr(true)} />;
}

const assetIconCategories = [
  {
    id: "common",
    label: "常用图标",
    icons: [
      "thiings:smartphone", "thiings:laptop", "thiings:camera", "thiings:headphones",
      "thiings:smartwatch", "thiings:house", "thiings:key", "thiings:lamp",
      "thiings:sofa", "thiings:coffee", "thiings:mug", "thiings:water-bottle-1",
      "thiings:backpack", "thiings:wallet", "thiings:credit-card", "thiings:calculator",
      "thiings:book", "thiings:notebook-223yak", "thiings:bicycle", "thiings:car",
      "thiings:airplane", "thiings:umbrella-kpw0ub", "thiings:medicine-capsule", "thiings:fitness-tracker",
      "thiings:camp-chair", "thiings:camping-tent", "thiings:suitcase", "thiings:power-strip",
    ],
  },
  ...thiingsIconCategories.map((category) => ({
    ...category,
    icons: category.id === "sport"
      ? ["thiings:badminton-racket", ...category.icons]
      : category.id === "health"
        ? ["thiings:medicine-bottle", ...category.icons]
        : category.icons,
  })),
];
const assetCategoryOptions = assetIconCategories.filter((category) => category.id !== "common").map((category) => category.label);
const assetIconNames = {
  box: "收纳盒",
  smartphone: "手机", "mobile-phone": "手机", phone: "电话", "phone-case": "手机壳", "phone-charger-cable": "充电线", laptop: "笔记本电脑", "desktop-computer": "台式电脑", "tablet-computer": "平板电脑", camera: "相机", headphones: "耳机", earbuds: "耳机", smartwatch: "智能手表", watch: "手表", keyboard: "键盘", "mechanical-keyboard": "机械键盘", "desktop-computer-mouse": "鼠标", "power-bank": "充电宝", "power-strip": "插排", router: "路由器", "hard-drive": "硬盘", house: "房屋", key: "钥匙", lamp: "台灯", sofa: "沙发", "office-chair": "办公椅", coffee: "咖啡", mug: "杯子", "water-bottle-1": "水瓶", backpack: "背包", wallet: "钱包", "credit-card": "银行卡", calculator: "计算器", book: "书籍", "notebook-223yak": "笔记本", bicycle: "自行车", car: "汽车", airplane: "飞机", "umbrella-kpw0ub": "雨伞", "medicine-capsule": "药品", "fitness-tracker": "运动手环", "camp-chair": "露营椅", "camping-tent": "帐篷", suitcase: "行李箱", "badminton-racket": "羽毛球拍", "medicine-bottle": "药瓶", dumbbell: "哑铃", "yoga-mat": "瑜伽垫", "game-controller": "游戏手柄", "puzzle-cube": "魔方", "air-fryer": "空气炸锅", "electric-kettle": "电水壶", "hair-dryer": "吹风机", "personal-scale": "体重秤",
};
function assetIconLabel(icon) {
  const name = icon.replace("thiings:", "");
  return thiingsIconLabels[name] || assetIconNames[name] || name.replaceAll("-", " ");
}

function assetCategory(item) {
  if (assetCategoryOptions.includes(item?.category)) return item.category;
  const iconCategory = assetIconCategories.find((category) => category.id !== "common" && category.icons.includes(item?.icon));
  if (iconCategory) return iconCategory.label;
  return {
    数码: "数码科技",
    家具: "家居日用",
    日用: "家居日用",
    美食: "美食饮品",
    服饰: "服饰穿戴",
    出行: "运动出行",
    其他: "娱乐爱好",
  }[item?.category] || "数码科技";
}

function AssetBoard({ androidApp, items = [], order = [], status = "服役中", onAdd, onUpdate, onDelete, onReorder }) {
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const formHeadingRef = useRef(null);
  const editButtonRef = useRef(null);
  const assetDragRef = useRef(null);
  const dragOrderRef = useRef([]);
  const [dragOrder, setDragOrder] = useState(null);
  const [draggingId, setDraggingId] = useState("");
  const [sortStatus, setSortStatus] = useState("");
  const [formName, setFormName] = useState("");
  const [formPrice, setFormPrice] = useState("");
  const [formDate, setFormDate] = useState(todayKey());
  const [formCategory, setFormCategory] = useState("数码科技");
  const [formStatus, setFormStatus] = useState("服役中");
  const [formSaleDate, setFormSaleDate] = useState("");
  const [formSalePrice, setFormSalePrice] = useState("");
  const [formRetirementDate, setFormRetirementDate] = useState("");
  const [formNotes, setFormNotes] = useState("");
  const [formIcon, setFormIcon] = useState("thiings:box");
  const [showIconPicker, setShowIconPicker] = useState(false);
  const [iconTab, setIconTab] = useState("common");
  const [iconQuery, setIconQuery] = useState("");
  const matchingIcons = iconQuery.trim()
    ? [...new Set(assetIconCategories.filter((category) => category.id !== "common").flatMap((category) => category.icons.filter((icon) => `${assetIconLabel(icon)} ${icon} ${category.label}`.toLowerCase().includes(iconQuery.trim().toLowerCase()))))]
    : assetIconCategories.find((category) => category.id === iconTab)?.icons || [];
  const assetList = applyAssetOrder(Array.isArray(items) ? items : [], order);
  const savedVisibleItems = assetList.filter((item) => (item.status || "服役中") === status);
  const visibleItems = dragOrder ? dragOrder.map((id) => savedVisibleItems.find((item) => item.id === id)).filter(Boolean) : savedVisibleItems;
  const today = todayKey();
  const stats = assetStats(savedVisibleItems, today);
  const count = savedVisibleItems.length;

  useLayoutEffect(() => {
    if (showForm) {
      formHeadingRef.current?.focus({ preventScroll: true });
      formHeadingRef.current?.scrollIntoView({ block: "center", behavior: "auto" });
    } else {
      if (editButtonRef.current?.isConnected) {
        editButtonRef.current.focus({ preventScroll: true });
        editButtonRef.current.closest(".asset-row")?.scrollIntoView({ block: "center", behavior: "auto" });
      }
      editButtonRef.current = null;
    }
  }, [showForm, editingId]);

  function startAssetDrag(event, id) {
    if (event.button !== 0 || event.isPrimary === false || assetDragRef.current || showForm || !onReorder) return;
    const list = event.currentTarget.closest(".asset-list");
    const row = event.currentTarget.closest("[data-asset-id]");
    let scrollElement = list.parentElement;
    while (scrollElement && !(scrollElement.scrollHeight > scrollElement.clientHeight && /auto|scroll/.test(getComputedStyle(scrollElement).overflowY))) scrollElement = scrollElement.parentElement;
    const ids = visibleItems.map((item) => item.id);
    dragOrderRef.current = ids;
    assetDragRef.current = { id, pointerId: event.pointerId, list, row, items, order, scrollElement: scrollElement || document.scrollingElement, initialIds: ids, startY: event.clientY, y: event.clientY, x: event.clientX, grabOffset: event.clientY - row.getBoundingClientRect().top, offset: 0, active: false, frame: 0, lastFrame: 0 };
    list.setPointerCapture(event.pointerId);
  }

  function positionDraggedAsset() {
    const drag = assetDragRef.current;
    if (!drag?.active) return;
    const rect = drag.row.getBoundingClientRect();
    const bounds = drag.list.getBoundingClientRect();
    const top = Math.max(bounds.top, Math.min(drag.y - drag.grabOffset, bounds.bottom - rect.height));
    drag.offset = top - (rect.top - drag.offset);
    drag.row.style.setProperty("--asset-drag-offset", `${drag.offset}px`);
  }

  function updateAssetDrag() {
    const drag = assetDragRef.current;
    if (!drag?.active) return;
    positionDraggedAsset();
    const bounds = drag.list.getBoundingClientRect();
    if (drag.x < bounds.left - 40 || drag.x > bounds.right + 40) return;
    const center = drag.y - drag.grabOffset + drag.row.getBoundingClientRect().height / 2;
    const rows = [...drag.list.querySelectorAll("[data-asset-id]")];
    const sourceIndex = rows.indexOf(drag.row);
    const targetIndex = rows.filter((row, index) => {
      const rect = row.getBoundingClientRect();
      return row !== drag.row && center > rect.top + rect.height / 2 + (index < sourceIndex ? -4 : 4);
    }).length;
    const ids = [...dragOrderRef.current];
    const currentIndex = ids.indexOf(drag.id);
    if (currentIndex === targetIndex || currentIndex < 0) return;
    ids.splice(currentIndex, 1);
    ids.splice(targetIndex, 0, drag.id);
    dragOrderRef.current = ids;
    setDragOrder(ids);
  }

  function scrollAssetDrag(time) {
    const drag = assetDragRef.current;
    if (!drag?.active) return;
    const scroll = drag.scrollElement;
    const bounds = scroll === document.scrollingElement ? { top: 0, bottom: window.innerHeight } : scroll.getBoundingClientRect();
    const header = document.querySelector(".phone-status")?.getBoundingClientRect();
    const bottomNav = document.querySelector(".bottom-nav")?.getBoundingClientRect();
    const top = Math.max(bounds.top, header?.bottom || 0);
    const bottom = Math.min(bounds.bottom, bottomNav?.height ? bottomNav.top : window.innerHeight, window.innerHeight);
    const speed = drag.y < top + 48 ? -Math.min(1, (top + 48 - drag.y) / 48) : drag.y > bottom - 48 ? Math.min(1, (drag.y - bottom + 48) / 48) : 0;
    const elapsed = drag.lastFrame ? Math.min(time - drag.lastFrame, 32) : 16;
    drag.lastFrame = time;
    scroll.scrollTop += speed * elapsed * .6;
    updateAssetDrag();
    drag.frame = requestAnimationFrame(scrollAssetDrag);
  }

  function moveDraggedAsset(event) {
    const drag = assetDragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    drag.y = event.clientY;
    drag.x = event.clientX;
    if (!drag.active) {
      if (Math.abs(drag.y - drag.startY) < 6) return;
      drag.active = true;
      setDraggingId(drag.id);
      drag.frame = requestAnimationFrame(scrollAssetDrag);
    }
    event.preventDefault();
    updateAssetDrag();
  }

  function finishAssetDrag(event, cancelled = false) {
    const drag = assetDragRef.current;
    if (!drag || (event.pointerId != null && event.pointerId !== drag.pointerId)) return;
    cancelAnimationFrame(drag.frame);
    drag.row.style.removeProperty("--asset-drag-offset");
    assetDragRef.current = null;
    setDraggingId("");
    setDragOrder(null);
    if (drag.list.hasPointerCapture(drag.pointerId)) drag.list.releasePointerCapture(drag.pointerId);
    if (!drag.active) return;
    if (cancelled) setSortStatus("已取消移动");
    else if (dragOrderRef.current.some((id, index) => id !== drag.initialIds[index])) {
      onReorder(dragOrderRef.current, status);
      setSortStatus("已保存物品顺序");
    }
  }

  function moveAssetWithKeyboard(id, direction) {
    if (assetDragRef.current || showForm || !onReorder) return;
    const ids = visibleItems.map((item) => item.id);
    const index = ids.indexOf(id), target = index + direction;
    if (index < 0 || target < 0 || target >= ids.length) return;
    [ids[index], ids[target]] = [ids[target], ids[index]];
    onReorder(ids, status);
    setSortStatus(`已移至第 ${target + 1} 位`);
  }

  useLayoutEffect(() => { positionDraggedAsset(); }, [visibleItems, draggingId]);
  useEffect(() => {
    const drag = assetDragRef.current;
    if (drag && (drag.items !== items || drag.order !== order || showForm)) finishAssetDrag({}, true);
  }, [items, order, showForm]);
  useEffect(() => () => { if (assetDragRef.current) cancelAnimationFrame(assetDragRef.current.frame); }, []);

  function resetForm() {
    setIconQuery("");
    setFormName(""); setFormPrice(""); setFormDate(todayKey()); setFormCategory("数码科技"); setFormStatus(status); setFormSaleDate(""); setFormSalePrice(""); setFormRetirementDate(""); setFormNotes(""); setFormIcon("thiings:box"); setIconTab("common"); setShowIconPicker(false); setEditingId(null); setShowForm(false);
  }

  function handleSubmit(e) {
    e.preventDefault();
    if (!formName.trim()) return;
    const values = { name: formName.trim(), price: Number(formPrice) || 0, purchaseDate: formDate, category: formCategory, status: formStatus, saleDate: formSaleDate, salePrice: formSalePrice === "" ? "" : Number(formSalePrice), retirementDate: formRetirementDate, notes: formNotes, icon: formIcon };
    if (editingId) {
      onUpdate(editingId, values);
    } else {
      onAdd(values);
    }
    resetForm();
  }

  function startEdit(item, button) {
    editButtonRef.current = button;
    setShowIconPicker(false); setIconQuery(""); setIconTab("common");
    setEditingId(item.id); setFormName(item.name); setFormPrice(String(item.price || "")); setFormDate(item.purchaseDate || todayKey()); setFormCategory(assetCategory(item)); setFormStatus(item.status || "服役中"); setFormSaleDate(item.saleDate || ""); setFormSalePrice(item.salePrice == null ? "" : String(item.salePrice)); setFormRetirementDate(item.retirementDate || ""); setFormNotes(item.notes || ""); setFormIcon(item.icon || "package"); setShowForm(true);
  }

  const assetForm = showForm && (
        <form className="asset-form" aria-label={editingId ? "编辑物品" : "添加物品"} onSubmit={handleSubmit}>
          <div className="asset-form-head">
            <h3 ref={formHeadingRef} tabIndex={-1}>{editingId ? "编辑物品" : "添加物品"}</h3>
            <button type="button" onClick={resetForm}>取消</button>
          </div>
          <div className="asset-name-row">
            <input value={formName} onChange={(e) => setFormName(e.target.value)} placeholder="物品名称" required />
            <button type="button" className="asset-icon-btn" aria-label="更换物品图标" aria-expanded={showIconPicker} onClick={() => setShowIconPicker(!showIconPicker)}>
              <span className="asset-icon-preview"><AssetIcon name={formIcon} size={34} /></span>
              <span className="asset-icon-edit">📷</span>
            </button>
          </div>
          {showIconPicker && (
            <div className="asset-icon-picker">
              <div className="asset-icon-picker-head">
                <strong>选择图标</strong>
                <button type="button" aria-label="关闭物品图标选择" onClick={() => setShowIconPicker(false)}>×</button>
              </div>
              <label className="icon-search"><span>搜索物品图标</span><input type="search" value={iconQuery} onChange={(event) => setIconQuery(event.target.value)} placeholder="手机、电脑、露营、camera…" /></label>
              <div className="asset-icon-tabs">
                {assetIconCategories.map((cat) => (
                  <button type="button" key={cat.id} aria-pressed={!iconQuery.trim() && iconTab === cat.id} className={!iconQuery.trim() && iconTab === cat.id ? "active" : ""} onClick={() => { setIconTab(cat.id); setIconQuery(""); }}>{cat.label}</button>
                ))}
              </div>
              <p className="icon-search-count">{iconQuery.trim() ? `找到 ${matchingIcons.length} 个图标` : "点击图标即可选用"} · 已选：{assetIconLabel(formIcon)}</p>
              {!matchingIcons.length && <p className="icon-search-empty">没有找到图标，试试物品名或分类。</p>}
              <div className="asset-icon-grid">
                {matchingIcons.map((icon) => (
                  <button type="button" key={icon} title={assetIconLabel(icon)} aria-label={`选择 ${assetIconLabel(icon)}`} aria-pressed={formIcon === icon} className={`asset-icon-cell ${formIcon === icon ? "selected" : ""}`} onClick={() => { setFormIcon(icon); setFormCategory(assetCategory({ icon })); setShowIconPicker(false); }}><AssetIcon name={icon} size={36} /></button>
                ))}
              </div>
            </div>
          )}
          <input value={formPrice} onChange={(e) => setFormPrice(e.target.value)} type="number" step="0.01" placeholder="价格" required />
          <label className="asset-field"><span>购买日期</span><input value={formDate} onChange={(e) => setFormDate(e.target.value)} type="date" required /></label>
          <div className="asset-form-row">
            <div className="asset-field">
              <label htmlFor="asset-category">物品分类</label>
              <WorkbenchSelect id="asset-category" value={formCategory} onChange={(e) => { const category = assetIconCategories.find((item) => item.label === e.target.value); setFormCategory(e.target.value); if (category) setIconTab(category.id); }}>
                {assetCategoryOptions.map((category) => <option value={category} key={category}>{category}</option>)}
              </WorkbenchSelect>
            </div>
            <div className="asset-field">
              <label htmlFor="asset-status">使用状态</label>
              <WorkbenchSelect id="asset-status" value={formStatus} onChange={(e) => setFormStatus(e.target.value)}>
                <option value="服役中">服役中</option><option value="退役">退役</option><option value="已出售">已出售</option>
              </WorkbenchSelect>
            </div>
          </div>
          {formStatus === "已出售" && (
            <div className="asset-form-row">
              <label className="asset-field"><span>出售日期</span><input value={formSaleDate} onChange={(e) => setFormSaleDate(e.target.value)} type="date" /></label>
              <label className="asset-field"><span>出售价格</span><input value={formSalePrice} onChange={(e) => setFormSalePrice(e.target.value)} type="number" min="0" step="0.01" placeholder="出售价格" /></label>
            </div>
          )}
          {formStatus === "退役" && (
            <label className="asset-field"><span>退役时间</span><input value={formRetirementDate} onChange={(e) => setFormRetirementDate(e.target.value)} type="date" /></label>
          )}
          <input value={formNotes} onChange={(e) => setFormNotes(e.target.value)} placeholder="备注（选填）" />
          <button type="submit" className="asset-submit">{editingId ? "保存修改" : "添加"}</button>
        </form>
  );

  return (
    <section className="asset-board">
      <div className="asset-summary">
        <div className="asset-summary-main">
          <strong>{status} · {count} 件</strong>
          {count > 0 && <div className="asset-summary-stats">
            <div><span>购入总额</span><strong>¥{stats.total.toLocaleString("zh-CN", { maximumFractionDigits: 2 })}</strong></div>
            {status === "已出售" ? <div>
              <span>售出总额</span><strong>{stats.saleCount ? "¥" + stats.sold.toLocaleString("zh-CN", { maximumFractionDigits: 2 }) : "—"}</strong>
              {stats.saleCount < count && <small>{count - stats.saleCount} 件未填售价</small>}
            </div> : status === "退役" ? <div>
              <span>平均使用时长</span><strong>{stats.dated ? Math.round(stats.days / stats.dated) + " 天" : "—"}</strong>
              {stats.dated < count && <small>{count - stats.dated} 件日期待补</small>}
            </div> : <div>
              <span>日均成本合计</span><strong>{stats.dated ? "¥" + stats.daily.toFixed(2) : "—"}</strong>
              <small>{stats.dated < count ? (count - stats.dated) + " 件日期待核对" : "每日约降 ¥" + stats.drop.toFixed(2)}</small>
            </div>}
          </div>}
        </div>
      </div>
      <button className="asset-add-btn" type="button" onClick={() => { editButtonRef.current = null; resetForm(); setShowForm(true); }}>+ 添加物品</button>
      {!editingId && assetForm}
      <span className="asset-sort-status" role="status">{sortStatus}</span>
      <div className="asset-list" onPointerMove={moveDraggedAsset} onPointerUp={finishAssetDrag} onPointerCancel={(event) => finishAssetDrag(event, true)} onLostPointerCapture={(event) => finishAssetDrag(event, true)} onKeyDown={(event) => { if (event.key === "Escape" && assetDragRef.current) { event.preventDefault(); finishAssetDrag(event, true); } }}>
        {visibleItems.length === 0 && <p className="empty">还没有{status}的资产。</p>}
        {visibleItems.map((item) => {
          const days = assetUsageDays(item, today);
          return (
            <div className={`asset-row ${status !== "服役中" && editingId !== item.id ? "asset-retired" : ""} ${draggingId === item.id ? "asset-dragging" : ""}`} data-asset-id={item.id} key={item.id}>
              <RecordRow androidApp={androidApp} item={item} editing={showForm && editingId === item.id} onEdit={startEdit}
                onDelete={() => { onDelete(item.id); if (editingId === item.id) resetForm(); }}
                status={<span className={`asset-status-tag ${status === "服役中" ? "active" : ""}`}>{status}</span>}
                handle={<button className="asset-drag-handle" type="button" title="拖动排序" aria-label={`拖动调整 ${item.name} 的顺序，或使用上下方向键`} aria-keyshortcuts="ArrowUp ArrowDown" disabled={showForm || visibleItems.length < 2} onPointerDown={(event) => startAssetDrag(event, item.id)} onKeyDown={(event) => { if (event.key === "ArrowUp" || event.key === "ArrowDown") { event.preventDefault(); moveAssetWithKeyboard(item.id, event.key === "ArrowUp" ? -1 : 1); } }}><DragHandleIcon /></button>}>
                <div className="asset-row-main">
                  <div className="asset-row-icon"><AssetIcon name={item.icon} size={36} /></div>
                  <div className="asset-row-info">
                    <strong>{item.name}</strong>
                    <small>¥{Number(item.price).toLocaleString()} · {days ? days + " 天" : "日期待核对"} · {assetCategory(item)}</small>
                    {item.status === "已出售" && <>
                      <small>出售日期 {item.saleDate || "未记录"}</small>
                      <small>出售价格 {item.salePrice !== "" && item.salePrice != null ? `¥${Number(item.salePrice).toLocaleString()}` : "未记录"}</small>
                    </>}
                    {item.status === "退役" && <small>退役时间 {item.retirementDate || "未记录"}</small>}
                  </div>
                  <div className="asset-row-cost">
                    <strong>{days ? <>¥{((Number(item.price) || 0) / days).toFixed(2)}<small>/天</small></> : "—"}</strong>
                  </div>
                </div>
              </RecordRow>
              {editingId === item.id && assetForm}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function WatchCheckin({ items = [], compact = false, tmdbResults = [], tmdbStatus = "", onSearchTmdb, onImportTmdb, onCheckin, onSyncTmdbRating, onRemoveCheckin, onRefreshCloud, syncStatus = "", watchCheckins = [] }) {
  const watchItems = items.filter((item) => item.status !== "已归档" && item.status !== "暂停/弃剧");
  const activeWatchItems = watchItems.filter((item) => item.status !== "看过的剧");
  const [selectedId, setSelectedId] = useState(activeWatchItems[0]?.id || watchItems[0]?.id || "");
  const [query, setQuery] = useState("");
  const [tmdbQuery, setTmdbQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [completedLibraryOpen, setCompletedLibraryOpen] = useState(false);
  const [mobileLibraryOpen, setMobileLibraryOpen] = useState(true);
  const [libraryToolsOpen, setLibraryToolsOpen] = useState(false);
  const [mobileRatingView, setMobileRatingView] = useState("seasons");
  const [details, setDetails] = useState(null);
  const [seasonData, setSeasonData] = useState(null);
  const [seasonNumber, setSeasonNumber] = useState("");
  const [checkedEpisodes, setCheckedEpisodes] = useState(new Set());
  const checkedEpisodesRef = useRef(new Set());
  const [seasonRating, setSeasonRating] = useState("");
  const [movieRating, setMovieRating] = useState("");
  const [detailStatus, setDetailStatus] = useState("");
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [seasonLoading, setSeasonLoading] = useState(false);
  const [ratingStatus, setRatingStatus] = useState("");
  const [expandedCompletedSeasons, setExpandedCompletedSeasons] = useState({});
  const [cloudRefreshing, setCloudRefreshing] = useState(false);
  const [historyQuery, setHistoryQuery] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyPanelOpen, setHistoryPanelOpen] = useState(false);
  const selected = watchItems.find((item) => item.id === selectedId) || watchItems[0];
  const mobileLibraryVisible = mobileLibraryOpen || watchItems.length === 0;
  const selectedType = selected ? tmdbMediaType(selected) : "tv";
  const isMovie = selectedType === "movie";
  const categoryLabel = (item) => {
    return mediaTypeLabel(item);
  };
  const filteredItems = watchItems.filter((item) => {
    const itemCategory = inferMediaCategory(item);
    const matchesCategory = category === "all" || itemCategory === category;
    const keyword = query.trim().toLowerCase();
    const matchesQuery = !keyword || [mediaTitle(item), item.title, item.originalTitle, item.status, item.platform].some((value) => String(value || "").toLowerCase().includes(keyword));
    return matchesCategory && matchesQuery;
  });
  const completedFilteredItems = filteredItems.filter((item) => item.status === "看过的剧");
  const visibleLibraryItems = completedLibraryOpen ? filteredItems : filteredItems.filter((item) => item.status !== "看过的剧");
  const watchItemCount = countUniqueWatchItems(watchItems);
  const visibleLibraryItemCount = countUniqueWatchItems(visibleLibraryItems);
  const seasonList = (details?.seasons || selected?.seasons || []).filter((season) => Number(season?.seasonNumber) > 0);
  const seasonOptions = seasonList.length ? seasonList : seasonNumber ? [{ seasonNumber: Number(seasonNumber), episodeCount: 0 }] : [];
  const activeSeason = seasonOptions.find((season) => Number(season.seasonNumber) === Number(seasonNumber)) || seasonOptions[0];
  const episodes = Array.isArray(seasonData?.episodes) ? seasonData.episodes : [];
  const episodeCount = Number(seasonData?.episodeCount || activeSeason?.episodeCount || episodes.length || 0);
  const checkedCount = checkedEpisodes.size;
  const seasonEpisodeNumbers = { ...selected?.seasonEpisodeNumbers, ...(episodes.length ? { [String(seasonNumber)]: episodes.map(episode => Number(episode.episodeNumber)) } : {}) };
  const overallWatchProgress = !isMovie ? seriesWatchProgress(seasonOptions, selected?.seasonProgress, seasonNumber, checkedEpisodes, episodeCount, seasonEpisodeNumbers) : null;
  const allEpisodesChecked = episodes.length > 0 && episodes.every((episode) => checkedEpisodes.has(Number(episode.episodeNumber)));
  const completedSeasonKey = `${selected?.id || ""}:${seasonNumber}`;
  const savedSeasonRating = String(selected?.seasonRatings?.[String(seasonNumber)] || "");
  const hasSeasonRating = Boolean(savedSeasonRating.trim());
  const seasonComplete = !isMovie && Number(seasonNumber) > 0 && hasCompleteEpisodeSet(Array.from(checkedEpisodes), episodeCount, seasonEpisodeNumbers[String(seasonNumber)]);
  const shouldCollapseSeason = mobileRatingView === "episodes" && seasonComplete && hasSeasonRating && !expandedCompletedSeasons[completedSeasonKey];
  const detailTitle = details?.title || mediaTitle(selected);
  const detailPoster = details?.posterUrl || selected?.posterUrl || "";
  const detailSummary = details?.review || mediaDescription(selected);
  const sortedHistory = Array.isArray(watchCheckins) ? [...watchCheckins].sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")) || String(b.time || "").localeCompare(String(a.time || ""))) : [];
  const historyKeyword = historyQuery.trim().toLowerCase();
  const filteredHistory = historyKeyword
    ? sortedHistory.filter((record) => [mediaTitle(record), record.title, record.type, record.season, record.episode].some((value) => String(value || "").toLowerCase().includes(historyKeyword)))
    : sortedHistory;
  const visibleHistory = historyOpen || historyKeyword ? filteredHistory : filteredHistory.slice(0, 5);

  useEffect(() => {
    if (!watchItems.some((item) => item.id === selectedId)) setSelectedId(activeWatchItems[0]?.id || watchItems[0]?.id || "");
  }, [activeWatchItems, selectedId, watchItems]);

  useEffect(() => {
    let cancelled = false;
    setDetails(null);
    setSeasonData(null);
    setSeasonNumber("");
    setDetailStatus("");
    setRatingStatus("");
    setMovieRating(String(selected?.rating || ""));
    setMobileRatingView("seasons");
    setDetailsLoading(false);
    setSeasonLoading(false);
    if (compact && mobileLibraryVisible) return undefined;
    if (!selected?.tmdbId) {
      setDetailStatus("该条目没有绑定 TMDB，无法读取季集信息");
      return undefined;
    }
    setDetailsLoading(true);
    fetch(`/api/tmdb/details?id=${encodeURIComponent(selected.tmdbId)}&type=${encodeURIComponent(selectedType)}`)
      .then(async (response) => {
        const text = await response.text();
        const payload = text ? JSON.parse(text) : {};
        if (!response.ok) throw new Error(payload.error || "TMDB 详情读取失败");
        if (!cancelled) setDetails(payload);
      })
      .catch((error) => {
        if (!cancelled) setDetailStatus(error.message || "TMDB 详情读取失败");
      })
      .finally(() => {
        if (!cancelled) setDetailsLoading(false);
      });
    return () => { cancelled = true; };
  }, [selected?.id, selected?.tmdbId, selectedType, compact, mobileLibraryVisible]);

  useEffect(() => {
    if (isMovie) {
      setSeasonNumber("");
      return;
    }
    if (!details && !selected?.seasons?.length) return;
    const available = (details?.seasons || selected?.seasons || []).filter((season) => Number(season?.seasonNumber) > 0);
    if (seasonNumber && available.some((season) => String(season.seasonNumber) === String(seasonNumber))) return;
    const preferred = selected?.season || details?.season || available[0]?.seasonNumber || "";
    if (preferred && String(preferred) !== String(seasonNumber)) setSeasonNumber(String(preferred));
  }, [details, isMovie, seasonNumber, selected?.season, selected?.seasons]);

  useEffect(() => {
    const savedProgress = selected?.seasonProgress?.[String(seasonNumber)] || [];
    const next = new Set(savedProgress.map((episode) => Number(episode)).filter((episode) => episode > 0));
    checkedEpisodesRef.current = next;
    setCheckedEpisodes(next);
  }, [seasonNumber, selected?.id, selected?.seasonProgress]);

  useEffect(() => {
    setSeasonRating(savedSeasonRating);
  }, [seasonNumber, selected?.id, savedSeasonRating]);

  useEffect(() => {
    let cancelled = false;
    if (!selected?.tmdbId || isMovie || !seasonNumber) {
      setSeasonData(null);
      return undefined;
    }
    if (Number(details?.season) === Number(seasonNumber) && Array.isArray(details?.episodes)) {
      setSeasonData({ seasonNumber: Number(seasonNumber), episodeCount: details.episodes.length, episodes: details.episodes });
      return undefined;
    }
    setSeasonData(null);
    setSeasonLoading(true);
    fetch(`/api/tmdb/details?id=${encodeURIComponent(selected.tmdbId)}&type=tv&season=${encodeURIComponent(seasonNumber)}`)
      .then(async (response) => {
        const text = await response.text();
        const payload = text ? JSON.parse(text) : {};
        if (!response.ok) throw new Error(payload.error || "TMDB 季集读取失败");
        if (!cancelled) setSeasonData(payload);
      })
      .catch((error) => {
        if (!cancelled) setDetailStatus(error.message || "TMDB 季集读取失败");
      })
      .finally(() => {
        if (!cancelled) setSeasonLoading(false);
      });
    return () => { cancelled = true; };
  }, [details, isMovie, seasonNumber, selected?.tmdbId]);

  function toggleEpisode(episodeNumber) {
    const next = new Set(checkedEpisodesRef.current);
    if (next.has(episodeNumber)) {
      next.delete(episodeNumber);
    } else {
      // 勾选某一集时，视为已连续看完到该集，自动补齐前面的集数。
      episodes.forEach((episode) => {
        const number = Number(episode.episodeNumber);
        if (Number.isFinite(number) && number > 0 && number <= episodeNumber) next.add(number);
      });
    }
    saveProgress(next);
  }

  function toggleAllEpisodes() {
    const allChecked = episodes.every((episode) => checkedEpisodesRef.current.has(Number(episode.episodeNumber)));
    saveProgress(allChecked ? new Set() : new Set(episodes.map((episode) => Number(episode.episodeNumber))));
  }

  function watchThroughEpisode(episodeNumber) {
    saveProgress(new Set([...checkedEpisodesRef.current, ...episodes.map(episode => Number(episode.episodeNumber)).filter(number => number > 0 && number <= episodeNumber)]));
  }

  function validRating(value) {
    const raw = Number(value);
    if (!Number.isFinite(raw) || raw < 0.5 || raw > 10) return null;
    return Math.round(raw * 2) / 2;
  }

  function saveProgress(next) {
    if (!selected || isMovie || !seasonNumber) return;
    checkedEpisodesRef.current = next;
    setCheckedEpisodes(next);
    onCheckin?.({ id: selected.id, mode: "season-progress", season: Number(seasonNumber), episodes: Array.from(next).sort((a, b) => a - b), episodeCount, episodeNumbers: episodes.map(episode => Number(episode.episodeNumber)), date: todayKey() });
    setRatingStatus("观看进度已自动保存");
  }

  async function saveSeasonRating() {
    if (!selected || isMovie || !seasonNumber) return;
    const rating = validRating(seasonRating);
    if (rating === null) {
      setRatingStatus("本季评分需在 0.5-10 之间");
      return;
    }
    setSeasonRating(String(rating));
    onCheckin?.({ id: selected.id, mode: "season-rating", season: Number(seasonNumber), episodes: Array.from(checkedEpisodes).sort((a, b) => a - b), episodeCount, episodeNumbers: episodes.map(episode => Number(episode.episodeNumber)), rating, date: todayKey() });
    if (episodeCount > 0 && checkedEpisodes.size >= episodeCount) {
      setExpandedCompletedSeasons((previous) => ({ ...previous, [completedSeasonKey]: false }));
    }
    if (!selected.tmdbId) {
      setRatingStatus(`第 ${seasonNumber} 季评分已保存`);
      return;
    }
    setRatingStatus(`第 ${seasonNumber} 季评分已保存，正在同步 TMDB…`);
    const ok = await onSyncTmdbRating?.({ id: selected.id, rating });
    setRatingStatus(ok ? `第 ${seasonNumber} 季评分已保存 · 已同步 TMDB` : `第 ${seasonNumber} 季评分已保存 · TMDB 同步失败`);
  }

  function saveMovie() {
    if (!selected || !isMovie) return;
    const rating = movieRating ? validRating(movieRating) : "";
    if (movieRating && rating === null) {
      setRatingStatus("电影评分需在 0.5-10 之间");
      return;
    }
    onCheckin?.({ id: selected.id, mode: "movie", rating, date: todayKey() });
    setRatingStatus("电影记录已保存");
  }

  async function syncMovieRating() {
    const rating = validRating(movieRating);
    if (!selected?.tmdbId || rating === null) return;
    setRatingStatus("正在同步 TMDB…");
    const ok = await onSyncTmdbRating?.({ id: selected.id, rating });
    setRatingStatus(ok ? "已同步到 TMDB" : "TMDB 同步失败");
  }

  async function refreshCloudCheckins() {
    if (!onRefreshCloud || cloudRefreshing) return;
    setCloudRefreshing(true);
    const ok = await onRefreshCloud();
    setCloudRefreshing(false);
    if (ok) setRatingStatus("已从云端刷新观看记录");
  }

  return (
    <section className={`watch-rating-panel ${mobileLibraryVisible ? "mobile-library-open" : compact ? watchDetailStyles.panel : ""}`}>
      <div className="watch-rating-heading">
        <div>
          <h2>观影评分</h2>
          <p>从片单找到作品，按 TMDB 的季和集记录观看进度</p>
        </div>
        <strong>{watchItemCount} 部</strong>
      </div>
      <div className="watch-library-topbar">
        <h2>我的片单 <small>{watchItemCount} 部</small></h2>
        <button type="button" aria-expanded={libraryToolsOpen} aria-controls="watch-library-tools" onClick={() => setLibraryToolsOpen(value => !value)}>{libraryToolsOpen ? "收起" : "添加作品"}</button>
      </div>
      {libraryToolsOpen && <div className="watch-library-tools" id="watch-library-tools">
      <div className="watch-rating-syncbar">
        <span>{syncStatus || "观看记录会在登录后同步到云端"}</span>
        <button type="button" onClick={refreshCloudCheckins} disabled={cloudRefreshing}>{cloudRefreshing ? "刷新中" : "刷新云端"}</button>
      </div>
      <form className="watch-rating-tmdb-search" onSubmit={(event) => { event.preventDefault(); onSearchTmdb?.(tmdbQuery); }}>
        <input value={tmdbQuery} onChange={(event) => setTmdbQuery(event.target.value)} placeholder="输入片名，查找新作品" aria-label="从 TMDB 搜索影视" />
        <button type="submit">查找</button>
      </form>
      {Array.isArray(tmdbResults) && tmdbResults.length > 0 && <div className="watch-rating-tmdb-results">
        {tmdbResults.map((item) => <button type="button" key={`${item.tmdbMediaType}-${item.tmdbId}`} onClick={() => {
          Promise.resolve(onImportTmdb?.(item)).then((addedItem) => {
            if (addedItem?.id) {
              setSelectedId(addedItem.id);
              setMobileLibraryOpen(false);
              setMobileRatingView("seasons");
            }
          });
        }}>
          <MediaPoster item={item} />
          <strong>{mediaTitle(item)}</strong>
          <small>{[item.year, item.type].filter(Boolean).join(" · ")}</small>
        </button>)}
      </div>}
      {tmdbStatus && <p className="watch-rating-search-status" role="status">{tmdbStatus}</p>}
      </div>}
      {watchItems.length === 0 ? <p className="empty">片单还是空的，点“添加作品”查找一部影视。</p> : (
        <>
          <div className="watch-rating-toolbar">
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索片名、平台或状态" aria-label="搜索片单" />
            <div className="watch-rating-categories" role="tablist" aria-label="影视类型">
              {[['all', '全部'], ['tv', '电视剧'], ['movie', '电影'], ['variety', '综艺'], ['anime', '动漫']].map(([value, label]) => (
                <button className={category === value ? "active" : ""} type="button" role="tab" aria-selected={category === value} key={value} onClick={() => setCategory(value)}>{label}</button>
              ))}
            </div>
          </div>
          <button className="watch-rating-mobile-picker-toggle" type="button" onClick={() => setMobileLibraryOpen((value) => !value)}>
            {mobileLibraryOpen ? "收起片单" : `更换作品 · ${detailTitle}`}
          </button>
          <div className="watch-rating-layout">
            <div className={`watch-rating-library ${mobileLibraryOpen ? "mobile-library-open" : ""}`}>
              <div className="watch-rating-library-head"><span>{visibleLibraryItemCount} 部{query || category !== "all" ? "符合筛选" : completedLibraryOpen ? "作品" : "待看与在追"}</span>{completedFilteredItems.length > 0 && <button type="button" onClick={() => setCompletedLibraryOpen((value) => !value)}>{completedLibraryOpen ? "隐藏看过" : `看过 ${countUniqueWatchItems(completedFilteredItems)}`}</button>}</div>
              {filteredItems.length === 0 ? <p className="empty">没有匹配的影视。</p> : visibleLibraryItems.length === 0 ? <p className="empty">当前只剩已看完的作品，点“看过”查看。</p> : <div className="watch-rating-library-grid">
                {visibleLibraryItems.map((item) => (
                  <button className={`watch-rating-media-card ${item.id === selected?.id ? "active" : ""}`} type="button" key={item.id} onClick={() => { setSelectedId(item.id); setMobileLibraryOpen(false); setMobileRatingView("seasons"); }}>
                    <MediaPoster item={item} className="watch-library-poster" />
                    <span className="watch-rating-media-copy"><strong>{mediaTitle(item)}</strong><small>{[item.year, categoryLabel(item)].filter(Boolean).join(" · ")}</small><span className="watch-library-state">{item.status === "看过的剧" ? "已看完" : item.status === "想看的剧" ? "想看" : item.status || "想看"}{item.rating ? ` · ${item.rating} 分` : ""}</span></span>
                  </button>
                ))}
              </div>}
            </div>
            {selected && <div className="watch-rating-detail">
              <div className="watch-rating-detail-head">
                {detailPoster ? <img src={detailPoster} alt="" /> : <span className="watch-rating-detail-poster">{detailTitle.slice(0, 1)}</span>}
               <div>
                 <span className="watch-rating-type">{categoryLabel(selected)}</span>
                 <h3>{detailTitle}</h3>
                 <p>{[details?.year || selected.year, details?.tmdbRating || selected.tmdbRating ? `TMDB ${details?.tmdbRating || selected.tmdbRating}` : "", ...visibleMediaTags(details?.tags || selected.tags)].filter(Boolean).join(" · ")}</p>
               </div>
             </div>
              {!compact && <div className="watch-rating-detail-body watch-rating-desktop-body">
                <p className="watch-rating-summary">{detailSummary}</p>
                {detailsLoading && <p className="watch-rating-status">正在读取 TMDB 详情…</p>}
                {detailStatus && <p className="watch-rating-status error">{detailStatus}</p>}
                {isMovie ? (
                <div className="watch-rating-movie-form">
                  <div><strong>电影整体评分</strong><small>看完后记录一次即可</small></div>
                  <input type="text" inputMode="decimal" value={movieRating} onChange={(event) => { setMovieRating(event.target.value); setRatingStatus(""); }} placeholder="0.5 - 10" aria-label="电影整体评分" />
                  <div className="watch-rating-actions"><button type="button" onClick={saveMovie}>保存电影记录</button>{selected.tmdbId && <button type="button" className="secondary" onClick={syncMovieRating} disabled={!movieRating}>同步 TMDB</button>}</div>
                </div>
                ) : (
                <>
                  <div className="watch-rating-season-head">
                    <label>选择季数<WorkbenchSelect value={seasonNumber} onChange={(event) => setSeasonNumber(event.target.value)} disabled={!seasonOptions.length}><option value="">选择季</option>{seasonOptions.map((season) => <option value={season.seasonNumber} key={season.seasonNumber}>第 {season.seasonNumber} 季{season.episodeCount ? ` · ${season.episodeCount} 集` : ""}</option>)}</WorkbenchSelect></label>
                    <div className="watch-rating-season-stats"><strong>{checkedCount}/{episodeCount || episodes.length} 集</strong><small>本季已看</small></div>
                    {episodes.length > 0 && <button type="button" className="secondary" onClick={toggleAllEpisodes}>{allEpisodesChecked ? "取消全选" : "全选本季"}</button>}
                  </div>
                  {seasonLoading ? <p className="watch-rating-status">正在读取第 {seasonNumber} 季的 TMDB 集数…</p> : episodes.length === 0 ? <p className="watch-rating-status">TMDB 暂未返回这一季的集数。</p> : <div className="watch-rating-episodes">
                    {episodes.map((episode) => {
                      const episodeNumber = Number(episode.episodeNumber);
                      const episodeImage = episode.stillUrl || activeSeason?.posterUrl || detailPoster;
                      return <label className={`watch-rating-episode ${checkedEpisodes.has(episodeNumber) ? "checked" : ""}`} key={episode.id || episodeNumber}>
                        <input type="checkbox" checked={checkedEpisodes.has(episodeNumber)} onChange={() => toggleEpisode(episodeNumber)} />
                        {episodeImage ? <img src={episodeImage} alt="" loading="lazy" /> : <span className="watch-rating-episode-placeholder">E{episodeNumber}</span>}
                        <span><strong>E{episodeNumber} · {episode.name || "未命名集数"}</strong><small>{[episode.airDate, episode.runtime ? `${episode.runtime} 分钟` : ""].filter(Boolean).join(" · ")}</small>{episode.overview && <p>{episode.overview}</p>}</span>
                      </label>;
                    })}
                  </div>}
                  <div className="watch-rating-season-footer">
                    <label><span>本季整体评分</span><input type="text" inputMode="decimal" value={seasonRating} onChange={(event) => { setSeasonRating(event.target.value); setRatingStatus(""); }} placeholder="看完本季后评分" /></label>
                    <div className="watch-rating-actions"><button type="button" className="secondary" onClick={saveSeasonRating} disabled={!seasonRating}>保存本季评分</button></div>
                  </div>
                </>
                )}
                {ratingStatus && <p className="watch-rating-status success">{ratingStatus}</p>}
              </div>}
              {compact && <div className="watch-rating-mobile-body">
                <div className={watchDetailStyles.header} data-watch-header>
                  <div className={watchDetailStyles.heading}>
                    <h3>{detailTitle}</h3>
                    {mobileRatingView === "episodes" && <small>第 {seasonNumber} 季</small>}
                  </div>
                  <div className={watchDetailStyles.actions}>
                    {mobileRatingView === "episodes" && <button type="button" onClick={() => setMobileRatingView("seasons")} aria-label="返回季列表"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14 6-6 6 6 6" /></svg></button>}
                    <button type="button" onClick={() => setMobileLibraryOpen(true)} aria-label="返回片单">片单</button>
                  </div>
                  {overallWatchProgress && <div className={watchDetailStyles.totalProgress} data-watch-total-progress><div><span>全剧进度</span><strong>{overallWatchProgress.percent}%</strong></div><progress max={overallWatchProgress.total} value={overallWatchProgress.watched} aria-label="全剧观看进度" /><small>已看 {overallWatchProgress.watched} / {overallWatchProgress.total} 集</small></div>}
                </div>
                {detailsLoading && <p className="watch-rating-status">正在读取 TMDB 详情…</p>}
                {detailStatus && <p className="watch-rating-status error">{detailStatus}</p>}
                {isMovie ? (
                  <div className="watch-mobile-movie">
                    {detailPoster ? <img src={detailPoster} alt="" /> : <span>{detailTitle.slice(0, 1)}</span>}
                    <div><strong>电影整体评分</strong><small>看完后记录一次即可</small><input type="text" inputMode="decimal" value={movieRating} onChange={(event) => { setMovieRating(event.target.value); setRatingStatus(""); }} placeholder="0.5 - 10" aria-label="电影整体评分" /><button type="button" onClick={saveMovie}>保存电影记录</button></div>
                  </div>
                ) : mobileRatingView === "seasons" ? (
                  <>
                    {episodes.find((episode) => episode.airDate && episode.airDate >= todayKey()) && <div className={watchDetailStyles.next} data-watch-next>
                      {(() => {
                        const nextEpisode = episodes.find((episode) => episode.airDate && episode.airDate >= todayKey());
                        return nextEpisode.stillUrl || detailPoster ? <img src={nextEpisode.stillUrl || detailPoster} alt="" width="112" height="63" /> : <span className={watchDetailStyles.nextPlaceholder}>E{nextEpisode.episodeNumber}</span>;
                      })()}
                      {(() => {
                        const nextEpisode = episodes.find((episode) => episode.airDate && episode.airDate >= todayKey());
                        return <div><small>下一集 · {nextEpisode.airDate}</small><strong>{nextEpisode.name || `第 ${nextEpisode.episodeNumber} 集`}</strong><span>第 {seasonNumber} 季 · 第 {nextEpisode.episodeNumber} 集</span></div>;
                      })()}
                    </div>}
                    <div className={watchDetailStyles.seasonHeading}><strong>季</strong><span>{seasonList.length} 季</span></div>
                    {seasonOptions.length === 0 ? <p className="watch-rating-status">{detailsLoading ? "正在读取 TMDB 季列表…" : "暂无季集信息，可搜索并更换已绑定 TMDB 的作品。"}</p> : <div className={watchDetailStyles.seasons}>
                      {seasonOptions.map((season) => {
                        const key = String(season.seasonNumber);
                        const progress = key === String(seasonNumber) ? checkedEpisodes.size : (Array.isArray(selected?.seasonProgress?.[key]) ? selected.seasonProgress[key].length : 0);
                        const count = Number(season.episodeCount || 0);
                        return <button type="button" className={watchDetailStyles.season} data-watch-season={season.seasonNumber} key={season.seasonNumber} onClick={() => { setExpandedCompletedSeasons((previous) => ({ ...previous, [`${selected?.id || ""}:${key}`]: false })); setSeasonNumber(key); setMobileRatingView("episodes"); }}>
                          {season.posterUrl ? <img src={season.posterUrl} alt="" loading="lazy" width="52" height="78" /> : <span className={watchDetailStyles.seasonPoster}>S{season.seasonNumber}</span>}
                          <span className={watchDetailStyles.seasonCopy}><strong>第 {season.seasonNumber} 季</strong><small>{season.airDate || "日期待定"}</small><b>已看 {progress}{count ? ` / ${count}` : ""} 集{count > 0 ? ` · ${Math.min(100, Math.round(progress / count * 100))}%` : ""}{count > 0 && hasCompleteEpisodeSet(key === String(seasonNumber) ? Array.from(checkedEpisodes) : selected?.seasonProgress?.[key], count) ? " · 已完成" : ""}</b></span>
                          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
                        </button>;
                      })}
                    </div>}
                  </>
                ) : (
                  <>
                    <div className="watch-mobile-episodes-head"><div><strong>观看进度</strong><small>{checkedCount}/{episodeCount || episodes.length} 集已看</small></div>{episodes.length > 0 && <button type="button" onClick={toggleAllEpisodes}>{allEpisodesChecked ? "取消全选" : "全选本季"}</button>}</div>
                    {shouldCollapseSeason ? (
                      <div className="watch-mobile-season-summary">
                        <div><strong>第 {seasonNumber} 季已完成</strong><span>已看 {checkedCount}/{episodeCount || episodes.length} 集 · 评分 {savedSeasonRating}</span></div>
                        <button type="button" onClick={() => setExpandedCompletedSeasons((previous) => ({ ...previous, [completedSeasonKey]: true }))}>展开修改</button>
                      </div>
                    ) : (
                      <>
                        {seasonLoading ? <p className="watch-rating-status">正在读取 TMDB 集数…</p> : <WatchEpisodeList key={`${completedSeasonKey}:${episodes.length}`} episodes={episodes} checkedEpisodes={checkedEpisodes} onToggle={toggleEpisode} onWatchThrough={watchThroughEpisode} posterUrl={activeSeason?.posterUrl || detailPoster} />}
                        <div className="watch-mobile-rating-footer"><label>本季整体评分<input type="text" inputMode="decimal" value={seasonRating} onChange={(event) => { setSeasonRating(event.target.value); setRatingStatus(""); }} placeholder="看完本季后评分" /></label><button type="button" className="secondary" onClick={saveSeasonRating} disabled={!seasonRating}>保存本季评分</button></div>
                      </>
                    )}
                  </>
                )}
                {ratingStatus && <p className="watch-rating-status success">{ratingStatus}</p>}
              </div>}
            </div>}
          </div>
        </>
      )}
      <div className={compact ? watchDetailStyles.history : "watch-checkin-history"}>
        {compact && <button className={watchDetailStyles.historyToggle} type="button" aria-expanded={historyPanelOpen} aria-controls="watch-history-content" onClick={() => setHistoryPanelOpen(value => !value)}><strong>观看记录 <small>{watchCheckins.length} 条</small></strong><span>{historyPanelOpen ? "收起" : "查看"}</span></button>}
        {(!compact || historyPanelOpen) && <div id="watch-history-content">
        <div className="watch-checkin-history-head"><strong>最近记录</strong><input value={historyQuery} onChange={(event) => setHistoryQuery(event.target.value)} placeholder="搜索作品或季集" />{!historyKeyword && filteredHistory.length > 5 && <button type="button" onClick={() => setHistoryOpen(!historyOpen)}>{historyOpen ? "收起" : "全部"}</button>}</div>
        {filteredHistory.length === 0 ? <p className="watch-checkin-history-empty">还没有观看记录。</p> : <div className="watch-checkin-history-list">{visibleHistory.map((record) => {
          const parent = items.find(item => item.id === record.consultationId);
          const posterItem = { ...parent, ...record, posterUrl: record.posterUrl || parent?.posterUrl || "" };
          const recordMeta = record.mode === "trakt-unmapped" ? "原始记录 · 集号待核对" : record.mode === "season"
            ? String(record.season) === "0"
              ? `特别篇 · 已看 ${(record.episodes || []).length} 集${record.seasonRating ? ` · 季度评分 ${record.seasonRating}` : ""}`
              : `第 ${record.season || ""} 季 · 已看 ${(record.episodes || []).length}/${record.episodeCount || (record.episodes || []).length} 集${record.seasonRating ? ` · 季度评分 ${record.seasonRating}` : ""}`
            : record.type === "电影" ? "电影" : `第 ${record.season ? `${record.season} 季 · ` : ""}第 ${record.episode || "?"} 集`;
          const sourceWatchCount = (record.traktHistory || []).filter(event => event.sourceActive !== false && !event.excluded).length;
          return <div className="watch-checkin-history-item" key={record.id}><MediaPoster item={posterItem} className="watch-checkin-history-poster" /><div className="watch-checkin-history-meta"><strong>{mediaTitle(record)}</strong><span>{recordMeta} · {record.date || ""} {record.time || ""}{sourceWatchCount > 1 ? ` · ${sourceWatchCount} 次观看` : ""}{record.tmdbRating ? ` · TMDB ${record.tmdbRating}` : ""}</span></div><button type="button" className="watch-checkin-remove" onClick={() => { if (window.confirm(`移除《${mediaTitle(record)}》这条记录吗？`)) onRemoveCheckin?.(record.id); }}>移除</button></div>;
        })}</div>}
        </div>}
      </div>
    </section>
  );
}

function MediaUpdates({ watchItems = [] }) {
  const [data, setData] = useState(null);
  const [status, setStatus] = useState("loading");
  const [selected, setSelected] = useState(0);
  const [expandedDay, setExpandedDay] = useState(null);
  const [platformFilter, setPlatformFilter] = useState("all");

  async function load() {
    setStatus("loading");
    try {
      const response = await fetch("/api/media-updates?days=7");
      const text = await response.text();
      const payload = text ? JSON.parse(text) : {};
      if (!response.ok || !payload.ok) throw new Error(payload.error || "加载失败");
      setData(payload);
      setStatus(Array.isArray(payload.days) && payload.days.length ? "ready" : "empty");
    } catch (error) {
      setStatus("error");
    }
  }

  useEffect(() => { load(); }, []);

  function dayLabel(key, index) {
    if (index === 0) return "今天";
    if (index === 1) return "明天";
    const date = new Date(key + "T00:00:00");
    return [weekdayText(date), date.getMonth() + 1 + "/" + date.getDate()].join(" ");
  }

  function isTracked(title) {
    const name = String(title || "").trim().toLowerCase();
    if (!name) return false;
    return (Array.isArray(watchItems) ? watchItems : []).some((item) => {
      const watch = String(item.title || "").trim().toLowerCase();
      if (!watch) return false;
      if (watch.includes(name) || name.includes(watch)) return true;
      return false;
    });
  }

  const ready = status === "ready";
  const days = ready && Array.isArray(data.days) ? data.days : [];
  const platformMetaMap = ready && data && data.platforms && typeof data.platforms === "object" ? data.platforms : {};
  const selectedDay = days[selected] || null;
  const visibleItems = selectedDay && Array.isArray(selectedDay.items) ? selectedDay.items : [];
  const platformList = Object.keys(platformMetaMap).length
    ? Object.keys(platformMetaMap).sort((a, b) => a.localeCompare(b))
    : Array.from(new Set(days.flatMap((day) => (day.items || []).map((item) => item.platform).filter(Boolean)))).sort((a, b) => a.localeCompare(b));
  const platformZhMap = Object.keys(platformMetaMap).length
    ? Object.fromEntries(platformList.map((name) => [name, platformMetaMap[name]?.displayName || name]))
    : Object.fromEntries(days.flatMap((day) => (day.items || []).map((item) => [item.platform, item.platformZh || item.platform])));
  const platformLevelMap = Object.keys(platformMetaMap).length
    ? Object.fromEntries(platformList.map((name) => [name, platformMetaMap[name]?.level || "中"]))
    : {};
  const filteredItems = platformFilter === "all" ? visibleItems : visibleItems.filter((item) => item.platform === platformFilter);
  const showCount = expandedDay === (selectedDay && selectedDay.date) ? filteredItems.length : Math.min(25, filteredItems.length);

  useEffect(() => {
    if (!ready || !days.length || platformFilter === "all") return;
    const hasMatch = (day) => (day.items || []).some((item) => item.platform === platformFilter);
    if (hasMatch(days[selected])) return;
    const first = days.findIndex(hasMatch);
    if (first >= 0) {
      setSelected(first);
      setExpandedDay(null);
    }
  }, [ready, days, platformFilter, selected]);

  return (
    <section className="media-updates-panel">
      <div className="panel-head">
        <div>
          <h2><MotionIcon name="quote" />各平台更新日历</h2>
          <p>{data?.sourceNote || "TVMaze 排期 · 欧美流媒体与电视网未来 7 天更新"}{status === "ready" && days.length ? " · " + days.length + " 天" : ""}</p>
        </div>
        <button className="chip-button" type="button" onClick={load} disabled={status === "loading"}>刷新</button>
      </div>
      {status === "loading" && <p className="empty">正在加载各平台更新…</p>}
      {status === "error" && <p className="empty">更新日历加载失败，可能是网络问题。<button type="button" onClick={load}>重试</button></p>}
      {status === "empty" && <p className="empty">暂时没有获取到更新数据。</p>}
      {ready && days.length > 0 && (
        <>
          <div className="media-updates-tabs">
            {days.map((day, index) => (
              <button className={selected === index ? "active" : ""} type="button" key={day.date} onClick={() => { setSelected(index); setExpandedDay(null); }}>
                <span>{dayLabel(day.date, index)}</span>
                <small>{day.items.length} 条</small>
              </button>
            ))}
          </div>
          {platformList.length > 1 && (
            <div className="media-updates-platforms" aria-label="平台校准筛选">
              <button className={platformFilter === "all" ? "active" : ""} type="button" onClick={() => setPlatformFilter("all")}>全部</button>
              {platformList.map((name) => (
                <button className={platformFilter === name ? "active" : ""} type="button" key={name} onClick={() => setPlatformFilter(name)}>
                  <span>{platformZhMap[name] || name}</span>
                  <small>{platformLevelMap[name] || "中"}</small>
                </button>
              ))}
            </div>
          )}
          {Object.keys(platformMetaMap).length > 0 && (
            <p className="media-updates-scale">平台校准：高 = 命中更稳；中 = 以 TVMaze 参考为主；中文标题优先用别名，其次 TMDB 回填。</p>
          )}
          {filteredItems.length === 0 ? (
            <p className="empty">这一天暂时没有排期数据。</p>
          ) : (
            <div className="media-updates-list">
              {filteredItems.slice(0, showCount).map((item) => {
                const tracked = isTracked(item.title);
                const itemTitle = mediaTitle(item);
                const titleSource = item.titleSource === "manual" ? "中译" : item.titleSource === "tvmaze-aka" ? "别名" : item.titleSource === "tmdb" ? "TMDB" : "";
                const meta = [hasLiveClock(item.airtime) ? item.airtime : "", item.platformZh || item.platform, item.type === "premiere" ? "首播" : item.type === "finale" ? "季终" : "", item.season ? "S" + item.season + "E" + item.number : ""].filter(Boolean).join(" · ");
                return (
                  <div className="media-update-row" key={selectedDay.date + "-" + (item.id || item.title) + "-" + item.season + "-" + item.number}>
                    <MediaPoster item={item} className="media-update-poster" />
                    <div className="media-update-main">
                      <div className="media-update-title-row">
                        <strong>{itemTitle}</strong>
                        {titleSource && <span className="media-update-origin">{titleSource}</span>}
                      </div>
                      <small>{meta}</small>
                    </div>
                    {tracked && <span className="media-update-tracked">在追</span>}
                  </div>
                );
              })}
              {filteredItems.length > 25 && expandedDay !== selectedDay.date && (
                <button className="media-updates-more" type="button" onClick={() => setExpandedDay(selectedDay.date)}>展开全部 {filteredItems.length} 条</button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
function AnimeUpdates() {
  const [data, setData] = useState(null);
  const [status, setStatus] = useState("loading");

  async function load() {
    setStatus("loading");
    try {
      const response = await fetch("/api/anime-updates");
      const text = await response.text();
      const payload = text ? JSON.parse(text) : {};
      if (!response.ok || !payload.ok) throw new Error(payload.error || "加载失败");
      setData(payload);
      setStatus(Array.isArray(payload.items) && payload.items.length ? "ready" : "empty");
    } catch {
      setStatus("error");
    }
  }

  useEffect(() => { load(); }, []);

  const items = status === "ready" && Array.isArray(data?.items) ? data.items : [];

  return (
    <section className="media-updates-panel anime-updates-panel">
      <div className="panel-head">
        <div>
          <h2><MotionIcon name="spark" />动漫资讯</h2>
          <p>{data?.sourceNote || "Kitsu 当前连载动漫"}{status === "ready" && items.length ? " · " + items.length + " 条" : ""}</p>
        </div>
        <button className="chip-button" type="button" onClick={load} disabled={status === "loading"}>刷新</button>
      </div>
      {status === "loading" && <p className="empty">正在加载动漫资讯…</p>}
      {status === "error" && <p className="empty">动漫资讯加载失败，可能是网络或数据源暂时不稳定。<button type="button" onClick={load}>重试</button></p>}
      {status === "empty" && <p className="empty">暂时没有获取到动漫资讯。</p>}
      {items.length > 0 && (
        <div className="media-updates-list">
          {items.map((item) => {
            const titleSource = item.titleSource === "manual" ? "中译" : item.titleSource === "tmdb" ? "TMDB" : "Kitsu";
            const meta = [item.score ? `评分 ${item.score}` : "", item.episodeCount ? `${item.episodeCount} 集` : "", item.startDate ? `开播 ${item.startDate}` : ""].filter(Boolean).join(" · ");
            return (
              <a className="media-update-row anime-update-row" key={item.id || item.title} href={item.url || undefined} target="_blank" rel="noreferrer">
                <MediaPoster item={item} className="media-update-poster" />
                <div className="media-update-main">
                  <div className="media-update-title-row">
                    <strong>{mediaTitle(item)}</strong>
                    <span className="media-update-origin">{titleSource}</span>
                  </div>
                  <small>{meta || item.status || "连载中"}</small>
                </div>
              </a>
            );
          })}
        </div>
      )}
    </section>
  );
}

function MediaGallery({ item, posterOnly = false }) {
  const [backdropUrl, setBackdropUrl] = useState(item?.backdropUrl || "");
  const galleryRef = useRef(null);
  const attempted = useRef(false);
  const fallbackImages = useRef([]);

  useEffect(() => {
    setBackdropUrl(item?.backdropUrl || "");
    attempted.current = false;
    fallbackImages.current = [];
  }, [item?.backdropUrl, item?.posterUrl, item?.tmdbId, item?.tvmazeId, item?.bangumiId]);

  useEffect(() => {
    if (posterOnly || backdropUrl || attempted.current || (!item?.tmdbId && !item?.tvmazeId && !item?.bangumiId) || !galleryRef.current) return;
    const controller = new AbortController();
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      const params = new URLSearchParams({ type: item.tmdbMediaType === "movie" ? "movie" : "tv" });
      if (item.tmdbId) params.set("id", item.tmdbId);
      if (item.tvmazeId) params.set("tvmazeId", item.tvmazeId);
      if (item.bangumiId) {
        params.set("bangumiId", item.bangumiId);
        params.set("name", item.bangumiName || item.originalTitle || item.title || "");
        params.set("nameCn", item.bangumiNameCn || item.titleZh || "");
        params.set("year", item.year || "");
      }
      fetch(`/api/media-artwork?${params}`, { signal: controller.signal })
        .then((response) => response.ok ? response.json() : { images: [] })
        .then((data) => {
          if (controller.signal.aborted) return;
          attempted.current = true;
          fallbackImages.current = (data.images || []).filter((url) => url !== item.backdropUrl);
          setBackdropUrl(fallbackImages.current.shift() || "");
        }).catch(() => { if (!controller.signal.aborted) attempted.current = true; });
    }, { rootMargin: "200px" });
    observer.observe(galleryRef.current);
    return () => { observer.disconnect(); controller.abort(); };
  }, [posterOnly, backdropUrl, item?.tmdbId, item?.tvmazeId, item?.bangumiId, item?.tmdbMediaType, item?.backdropUrl, item?.bangumiName, item?.originalTitle, item?.title, item?.bangumiNameCn, item?.titleZh, item?.year]);

  if (posterOnly) return <MediaPoster item={item} className="media-recommendation-cover" />;

  return (
    <div ref={galleryRef} className={`media-gallery${!backdropUrl ? " media-gallery-poster-only" : ""}`}>
      <div className="media-poster-thumb">
        <MediaPoster item={item} className="media-gallery-poster" />
      </div>
      {backdropUrl && (
        <div className="media-still">
          <img src={backdropUrl} alt="" loading="lazy" decoding="async" onError={() => setBackdropUrl(fallbackImages.current.shift() || "")} />
        </div>
      )}
    </div>
  );
}

async function fetchTmdbResults(keyword) {
  const response = await fetch(`/api/tmdb/search?query=${encodeURIComponent(keyword)}`);
  const text = await response.text();
  const data = text ? JSON.parse(text) : {};
  if (!response.ok) throw new Error(data.error || data.status_message || "搜索失败");
  return Array.isArray(data.results) ? data.results : [];
}

function WatchSchedule({ items = [], compact = false, activeView = "today", tmdbResults = [], tmdbStatus, tmdbSections = [], tmdbRecommendationStatus, animeRecommendationInfo, onSearchTmdb, onImportTmdb, onLoadRecommendations, onSyncTmdbWatchlist, onRefreshTmdbTracked, onDeleteItem, onWatchCheckin, onSyncTmdbRating, onRemoveCheckin, onRefreshWatchCheckins, syncStatus = "", watchCheckins = [], recentWatched: providedRecentWatched }) {
  const today = new Date();
  const [expanded, setExpanded] = useState(false);
  const [tmdbQuery, setTmdbQuery] = useState("");
  const [watchListOpen, setWatchListOpen] = useState(false);
  const [watchListQuery, setWatchListQuery] = useState("");
  const [watchListStatus, setWatchListStatus] = useState("all");
  const [movieSectionId, setMovieSectionId] = useState("movieHot");
  const [tvSectionId, setTvSectionId] = useState("tvHot");
  const [varietySectionId, setVarietySectionId] = useState("varietyHot");
  const [animeSectionId, setAnimeSectionId] = useState("animeHot");
  const [recommendationMode, setRecommendationMode] = useState("hot");
  const [recommendationExpanded, setRecommendationExpanded] = useState(false);
  const allItems = Array.isArray(items) ? items : [];
  const recentWatched = providedRecentWatched ?? recentWatchedMedia(watchCheckins, allItems, todayKey());
  const managedWatchItems = activeView === "today" || activeView === "rating" ? allItems.filter((item) => item.status !== "已归档") : [];
  const watchListKeyword = watchListQuery.trim();
  const hasActiveWatchFilter = Boolean(watchListKeyword) || watchListStatus !== "all";
  const filteredWatchItems = managedWatchItems.filter((item) => {
    const statusMatched = watchListStatus === "all" || item.status === watchListStatus;
    return statusMatched && itemMatchesQuery(item, watchListQuery, [
      "title",
      "status",
      "year",
      "type",
      "platform",
      "source",
      (record) => record.tags || [],
    ]);
  });
  const visibleWatchItems = watchListOpen || hasActiveWatchFilter ? filteredWatchItems.slice(0, watchListOpen ? filteredWatchItems.length : 8) : [];
  const watchStatusSummary = consultationStatuses
    .map((status) => ({ status, count: countUniqueWatchItems(managedWatchItems, (item) => item.status === status) }))
    .filter((item) => item.count > 0);
  const managedWatchCount = countUniqueWatchItems(managedWatchItems);
  const searchResults = Array.isArray(tmdbResults) ? tmdbResults : [];
  const showRecommendations = ["tv", "movies", "variety", "anime"].includes(activeView);
  const recommendationSections = showRecommendations && Array.isArray(tmdbSections) ? tmdbSections : [];
  const watchedIds = new Set(
    showRecommendations ? allItems
      .filter((item) => item.status === "看过的剧")
      .map((item) => tmdbItemKey(item))
      .filter(Boolean) : [],
  );
  const watchedTitles = new Set(
    showRecommendations ? [
      ...allItems.filter((item) => item.status === "看过的剧").map((item) => mediaTitle(item)),
      ...(Array.isArray(watchCheckins) ? watchCheckins.map((record) => record.title) : []),
    ]
      .map((title) => String(title || "").trim().toLowerCase())
      .filter(Boolean) : [],
  );
  const isAlreadyWatched = (item) => {
    const itemId = tmdbItemKey(item);
    const itemTitle = mediaTitle(item).trim().toLowerCase();
    return (itemId && watchedIds.has(itemId)) || (itemTitle && watchedTitles.has(itemTitle));
  };
  const filterRecommendationSections = (sections) => sections.map((section) => ({
    ...section,
    items: (Array.isArray(section.items) ? section.items : [])
      .filter((item) => {
        const expectedKind = recommendationKind(section.id);
        const isAnimeSection = String(section.id || "").startsWith("anime");
        const isAnimeItem = item?.category === "anime" || item?.type === "动漫";
        const isTmdbMovie = expectedKind === "movie" && item?.source === "TMDB";
        const matchesKind = isAnimeSection ? isAnimeItem : sourceMediaKind(item) === expectedKind;
        return matchesKind && (expectedKind !== "movie" || isTmdbMovie) && !isAlreadyWatched(item);
      })
      .map((item) => normalizeRecommendationItem(item, section.id)),
  }));
  const recommendationSectionDefaults = [
    { id: "movieHot", title: "近期热播", items: [] },
    { id: "movieUpcoming", title: "即将上线", items: [] },
    { id: "movieHistory", title: "历史热榜", items: [] },
    { id: "tvHot", title: "近期热播", items: [] },
    { id: "tvUpcoming", title: "即将上线", items: [] },
    { id: "tvHistory", title: "历史热榜", items: [] },
    { id: "varietyHot", title: "近期热播", items: [] },
    { id: "varietyUpcoming", title: "即将上线", items: [] },
    { id: "varietyHistory", title: "历史热榜", items: [] },
    { id: "animeHot", title: "近期热播", items: [] },
    { id: "animeToday", title: "今日放送", items: [] },
    { id: "animeSeason", title: "当季新番", items: [] },
    { id: "animeHistory", title: "历史热榜", items: [] },
  ];
  const sectionsWithDefaults = recommendationSections.length
    ? [...recommendationSections, ...recommendationSectionDefaults.filter((fallback) => !recommendationSections.some((section) => section.id === fallback.id))]
    : recommendationSectionDefaults;
  const visibleRecommendationSections = filterRecommendationSections(sectionsWithDefaults);
  const recommendationGroups = {
    movies: ["movieHot", "movieUpcoming", "movieHistory"],
    tv: ["tvHot", "tvUpcoming", "tvHistory"],
    variety: ["varietyHot", "varietyUpcoming", "varietyHistory"],
    anime: ["animeHot", "animeToday", "animeSeason", "animeHistory"],
  };
  const activeRecommendationOptions = (recommendationGroups[activeView] || [])
    .map((id) => visibleRecommendationSections.find((section) => section.id === id))
    .filter(Boolean);
  const selectedRecommendationId = activeView === "movies"
    ? movieSectionId
    : activeView === "tv"
      ? tvSectionId
      : activeView === "variety"
        ? varietySectionId
        : activeView === "anime"
          ? animeSectionId
          : "";
  const selectedSourceSection = activeRecommendationOptions.find((section) => section.id === selectedRecommendationId) || activeRecommendationOptions[0];
  const recommendationModeLabels = activeView === "anime" ? {
    hot: "当季热门", high: "高分经典", rising: "今日放送", personal: "当季新番",
  } : {
    hot: "热门",
    high: "高分",
    rising: "上升",
    personal: "为你推荐",
  };
  const recommendationModeSectionId = {
    hot: activeRecommendationOptions.find((section) => section.id.endsWith("Hot"))?.id,
    high: activeRecommendationOptions.find((section) => section.id.endsWith("History"))?.id,
    rising: activeView === "anime" ? "animeToday" : activeRecommendationOptions.find((section) => section.id.endsWith("Upcoming"))?.id,
    personal: activeView === "anime" ? "animeSeason" : selectedRecommendationId,
  };
  const modeSourceSection = recommendationMode === "personal" && activeView !== "anime"
    ? selectedSourceSection
    : activeRecommendationOptions.find((section) => section.id === recommendationModeSectionId[recommendationMode]) || selectedSourceSection;
  const modeItems = Array.isArray(modeSourceSection?.items) ? modeSourceSection.items : [];
  const personalRecommendationSections = activeView === "tv"
    ? [...activeRecommendationOptions, ...visibleRecommendationSections.filter((section) => section.id === "tvPersonal")]
    : activeRecommendationOptions;
  const personalItems = recommendationMode === "personal" && activeView !== "anime"
    ? [...modeItems, ...personalRecommendationSections.flatMap((section) => Array.isArray(section.items) ? section.items : [])]
      .filter((item, index, list) => {
        const key = recommendationItemKey(item);
        return key && list.findIndex((candidate) => recommendationItemKey(candidate) === key) === index;
      })
      .sort((a, b) => Number(b.tmdbRating || b.voteAverage || 0) - Number(a.tmdbRating || a.voteAverage || 0))
    : modeItems;
  const selectedRecommendationSection = modeSourceSection ? {
    ...modeSourceSection,
    title: recommendationModeLabels[recommendationMode],
    items: personalItems,
  } : null;
  const selectedRecommendationItems = personalItems;
  const selectedRecommendationCount = selectedRecommendationItems.length;
  const loadingRecommendations = activeView === "anime" ? animeRecommendationInfo?.loading : tmdbRecommendationStatus === "loading";
  const visibleRecommendationItems = recommendationExpanded ? selectedRecommendationItems : selectedRecommendationItems.slice(0, 20);
  const selectedRecommendationIcon = activeView === "anime" ? "spark" : activeView === "variety" ? "screen" : selectedRecommendationSection?.id?.startsWith("movie") ? "movie" : "tv";
  useEffect(() => {
    setRecommendationExpanded(false);
  }, [activeView, selectedRecommendationId]);
  function selectRecommendationSection(id) {
    if (activeView === "movies") setMovieSectionId(id);
    if (activeView === "tv") setTvSectionId(id);
    if (activeView === "variety") setVarietySectionId(id);
    if (activeView === "anime") setAnimeSectionId(id);
    if (activeView === "anime") setRecommendationMode({ animeHot: "hot", animeHistory: "high", animeToday: "rising", animeSeason: "personal" }[id] || "hot");
    else setRecommendationMode(id.endsWith("History") ? "high" : id.endsWith("Upcoming") ? "rising" : "hot");
  }
  useEffect(() => {
    if (activeView !== "anime") return undefined;
    onLoadRecommendations({ animeOnly: true });
    const timer = setInterval(() => onLoadRecommendations({ animeOnly: true }), 15 * 60 * 1000);
    return () => clearInterval(timer);
  }, [activeView]);
  function removeWatchItem(item) {
    if (!onDeleteItem) return;
    if (window.confirm(`确定把《${item.title}》移出片单吗？`)) onDeleteItem(item.id);
  }
  const todayDateKey = toDateKey(today);
  const showCalendar = activeView === "today";
  const calendarEntries = useMemo(() => {
    const byDate = new Map();
    if (!showCalendar) return byDate;
    const add = (dateKey, entry) => {
      if (!dateKey) return;
      if (!byDate.has(dateKey)) byDate.set(dateKey, []);
      byDate.get(dateKey).push(entry);
    };
    for (const item of allItems) {
      if (["看过的剧", "暂停/弃剧", "已归档"].includes(item.status)) continue;
      if (Array.isArray(item.episodeSchedule) && item.episodeSchedule.length) {
        for (const episode of item.episodeSchedule) {
          add(episode.date, { ...item, nextAirDate: episode.date, updateEpisode: episode.episode, episodeTitle: episode.title || "", season: episode.season || item.season });
        }
      } else if (item.nextAirDate) {
        for (const entry of watchEntriesForDate([item], item.nextAirDate)) add(item.nextAirDate, entry);
      }
    }
    return byDate;
  }, [allItems, showCalendar]);
  const itemsForDate = (dateKey) => calendarEntries.get(dateKey) || [];

  const week = useMemo(() => Array.from({ length: 7 }, (_, index) => {
    const date = new Date(today);
    date.setDate(today.getDate() + index);
    const dateKey = toDateKey(date);
    return {
      date,
      dateKey,
      updates: itemsForDate(dateKey),
    };
  }), [todayDateKey, calendarEntries]);
  const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
  const monthGridStart = new Date(monthStart);
  const mondayOffset = (monthStart.getDay() + 6) % 7;
  monthGridStart.setDate(monthStart.getDate() - mondayOffset);
  const monthDays = useMemo(() => Array.from({ length: 42 }, (_, index) => {
    const date = new Date(monthGridStart);
    date.setDate(monthGridStart.getDate() + index);
    const dateKey = toDateKey(date);
    return {
      date,
      dateKey,
      inMonth: date.getMonth() === today.getMonth(),
      updates: itemsForDate(dateKey),
    };
  }), [todayDateKey, calendarEntries]);
  const calendarDays = expanded ? monthDays : week;
  const [selectedDate, setSelectedDate] = useState(todayDateKey);
  useEffect(() => { setSelectedDate(todayDateKey); }, [todayDateKey]);
  const selected = calendarDays.find((day) => day.dateKey === selectedDate) || week[0];
  const visibleSelectedDate = selected.dateKey;
  const selectedSummary = dayUpdateSummary(selected.updates);
  const timeline = selected.updates
    .flatMap((item) => {
      if (item.updateEpisode) return [item];
      const current = Number(item.currentEpisode || 0);
      const episodes = parseEpisodeList(item.updateEpisodes, current > 0 ? current + 1 : 0);
      return (episodes.length ? episodes : [0]).map((episode) => ({ ...item, updateEpisode: episode }));
    })
    .sort((a, b) => String(a.airTime || "23:59").localeCompare(String(b.airTime || "23:59")));

  return (
    <section className="watch-shell">
      {activeView === "today" && (
        <>
          <section className="tmdb-panel">
            <div className="tmdb-panel-head">
              <div className="tmdb-panel-title">
                <span><MotionIcon name="search" /></span>
                <strong>搜索影视</strong>
              </div>
              <button className="tmdb-sync-button" type="button" onClick={onSyncTmdbWatchlist} disabled={tmdbStatus?.startsWith("正在同步") } aria-busy={tmdbStatus?.startsWith("正在同步")}>
                <MotionIcon name="sync" />
                <span>{tmdbStatus?.startsWith("正在同步") ? "同步中…" : "同步到 TMDB"}</span>
              </button>
            </div>
            <form className="tmdb-search" onSubmit={(event) => {
              event.preventDefault();
              onSearchTmdb(tmdbQuery);
            }}>
              <input value={tmdbQuery} onChange={(event) => setTmdbQuery(event.target.value)} placeholder="搜索剧名" aria-label="搜索影视名称" />
              <button className="chip-button" type="submit">搜索</button>
            </form>
            {tmdbStatus && tmdbStatus !== "输入剧名搜索，点击结果即可加入观影列表和待看清单" && <p className="tmdb-action-status" role="status">{tmdbStatus}</p>}
            <div className="tmdb-results">
              {searchResults.map((item) => (
                <button className="tmdb-result" type="button" key={`${item.type}-${item.tmdbId}`} onClick={() => onImportTmdb(item)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onImportTmdb(item); } }}>
                  <MediaPoster item={item} />
                  <strong>{mediaTitle(item)}</strong>
                  <small>{[item.year, item.type].filter(Boolean).join(" · ")}</small>
                </button>
              ))}
            </div>
          </section>
          <section className={`watch-calendar ${watchCalendarStyles.calendar}`}>
            <div className={watchCalendarStyles.header}>
              <h2 className={watchCalendarStyles.monthTitle}>{today.toLocaleDateString("zh-CN", { month: "long" })}<span>{today.getFullYear()}</span></h2>
              <div className={watchCalendarStyles.actions}>
                <button className={watchCalendarStyles.refresh} type="button" onClick={onRefreshTmdbTracked}><MotionIcon name="sync" /><span>刷新更新</span></button>
                <button className={watchCalendarStyles.toggle} type="button" aria-label={expanded ? "收起月历" : "展开月历"} aria-expanded={expanded} aria-controls="watch-calendar-days" onClick={() => setExpanded(!expanded)}><SelectChevron /></button>
              </div>
            </div>
            {expanded && <div className={watchCalendarStyles.weekdays} aria-hidden="true">{["一", "二", "三", "四", "五", "六", "日"].map((day) => <span key={day}>{day}</span>)}</div>}
            <div id="watch-calendar-days" className={`${watchCalendarStyles.grid} ${expanded ? watchCalendarStyles.month : ""}`} key={expanded ? "month" : "week"}>
              {calendarDays.map((day) => {
                const summary = dayUpdateSummary(day.updates);
                return (
                  <button className={watchCalendarStyles.day} type="button" key={day.dateKey} data-outside-month={day.inMonth === false} aria-label={`${day.dateKey} · ${summary.shows ? `${summary.shows} 部剧，${summary.episodes} 集更新` : "暂无更新"}`} aria-current={day.dateKey === week[0].dateKey ? "date" : undefined} aria-pressed={day.dateKey === visibleSelectedDate} aria-controls="watch-calendar-updates" title={day.updates.map((item) => `${mediaTitle(item)}${item.updateEpisode ? ` · 第${item.updateEpisode}集` : ""}`).join("\n")} onClick={() => setSelectedDate(day.dateKey)}>
                    {!expanded && <span className={watchCalendarStyles.weekday}>{weekdayText(day.date)}</span>}
                    <strong>{day.date.getDate()}</strong>
                    <i className={watchCalendarStyles.indicator} data-level={summary.level} aria-hidden="true" />
                  </button>
                );
              })}
            </div>
          </section>
          <div id="watch-calendar-updates" className={`watch-timeline ${watchCalendarStyles.timeline}`}>
            <div className={watchCalendarStyles.selectionSummary} aria-live="polite" aria-atomic="true">
              <strong>{selected.date.getMonth() + 1} 月 {selected.date.getDate()} 日<span>{weekdayText(selected.date)}</span></strong>
              <span>{selectedSummary.shows ? `${selectedSummary.episodes} 集更新` : "暂无更新"}</span>
            </div>
            {timeline.length === 0 && <p className="empty">这一天还没有追剧更新。给剧集填写“下次更新日期”和“更新时间”后，会显示在这里。</p>}
            {timeline.map((item) => {
              const updateEpisode = Number(item.updateEpisode || 0);
              const total = Number(item.totalEpisodes || 0);
              const progress = total > 0 && updateEpisode > 0 ? Math.min(100, Math.round((updateEpisode / total) * 100)) : 0;
              return (
                <article className="watch-item" key={`${item.id}-${updateEpisode || "next"}`}>
                  <div className="timeline-dot" />
                  {hasLiveClock(item.airTime) && <div className="watch-time">{item.airTime}</div>}
                  <div className="watch-card">
                    <div className="poster-box">
                      <MediaPoster item={item} />
                    </div>
                    <div className="watch-info">
                      <div className="watch-title-row">
                        <strong>{mediaTitle(item)}</strong>
                        <small>{item.platform || "本地"}</small>
                      </div>
                      <p>{[item.year, item.type || "剧集", ...visibleMediaTags(item.tags)].filter(Boolean).join(" · ")}</p>
                      <div className="episode-line">
                        <span>第 {item.season || 1} 季</span>
                        <strong>{updateEpisode ? `${updateEpisode} 集` : "-- 集"}</strong>
                        {total > 0 && <span>共 {total} 集</span>}
                      </div>
                      {total > 0 && <div className="watch-progress"><i style={{ transform: `scaleX(${progress / 100})` }} /></div>}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
          <section className="watch-list-panel">
            <div className="panel-head">
              <div>
                <h2>我的片单</h2>
                <p>已加入 {managedWatchCount} 部，默认收起；搜索或展开后再管理</p>
              </div>
              <button className="chip-button" type="button" aria-expanded={watchListOpen} aria-controls="watch-list-entries" onClick={() => setWatchListOpen(!watchListOpen)}>
                {watchListOpen ? "收起片单" : "管理片单"}
              </button>
            </div>
            <div className="watch-list-tools">
              <input value={watchListQuery} onChange={(event) => setWatchListQuery(event.target.value)} placeholder="搜索片名、状态、年份、平台" />
              {hasActiveWatchFilter && <button type="button" onClick={() => { setWatchListQuery(""); setWatchListStatus("all"); }}>清空</button>}
            </div>
            <div className="watch-list-summary" aria-label="片单状态概览">
              <button className={watchListStatus === "all" ? "active" : ""} type="button" onClick={() => setWatchListStatus("all")}>全部 {managedWatchCount}</button>
              {watchStatusSummary.length === 0 && <span>暂无片单</span>}
              {watchStatusSummary.map((item) => (
                <button className={watchListStatus === item.status ? "active" : ""} type="button" key={item.status} onClick={() => setWatchListStatus(item.status)}>
                  {item.status} {item.count}
                </button>
              ))}
            </div>
            {(watchListOpen || hasActiveWatchFilter) ? (
              <div className="watch-list" id="watch-list-entries">
                {managedWatchItems.length === 0 && <p className="empty">还没有加入影视，先搜索或从电影/电视剧里添加。</p>}
                {managedWatchItems.length > 0 && filteredWatchItems.length === 0 && <p className="empty">没有找到匹配的片单条目。</p>}
                {visibleWatchItems.map((item) => (
                  <article className="watch-list-row" key={item.id}>
                    <div className="watch-list-poster">
                      <MediaPoster item={item} />
                    </div>
                    <div>
                      <strong>{mediaTitle(item)}</strong>
                      <small>{[item.status, item.year, item.type || "剧集"].filter(Boolean).join(" · ")}</small>
                    </div>
                    <button type="button" onClick={() => removeWatchItem(item)}>移除</button>
                  </article>
                ))}
                {!watchListOpen && filteredWatchItems.length > visibleWatchItems.length && (
                  <button className="watch-list-more" type="button" onClick={() => setWatchListOpen(true)}>
                    展开全部 {filteredWatchItems.length} 条
                  </button>
                )}
              </div>
            ) : (
              <p className="watch-list-collapsed">片单默认收起，后续数量变多时用搜索定位，或点“管理片单”展开处理。</p>
            )}
          </section>
        </>
      )}
      {activeView === "rating" && (
        <WatchCheckin items={managedWatchItems} compact={compact} tmdbResults={tmdbResults} tmdbStatus={tmdbStatus} onSearchTmdb={onSearchTmdb} onImportTmdb={onImportTmdb} onCheckin={onWatchCheckin} onSyncTmdbRating={onSyncTmdbRating} onRemoveCheckin={onRemoveCheckin} onRefreshCloud={onRefreshWatchCheckins} syncStatus={syncStatus} watchCheckins={watchCheckins} />
      )}
      {activeView === "recent" && <RecentWatch records={recentWatched} />}
      {selectedRecommendationSection && (
        <section className="tmdb-recommendations">
          <div className="recommendation-mode-tabs" aria-label="榜单类型">
            {Object.entries(recommendationModeLabels).map(([mode, label]) => (
              <button className={recommendationMode === mode ? "active" : ""} type="button" key={mode} onClick={() => { setRecommendationMode(mode); setRecommendationExpanded(false); }}>
                {label}
              </button>
            ))}
          </div>
          <div className="panel-head">
            <div>
              <h2 className="icon-heading"><MotionIcon name={selectedRecommendationIcon} />{selectedRecommendationSection.title}</h2>
            </div>
            <div className="recommendation-actions">
              <WorkbenchSelect aria-label="选择推荐榜单" value={selectedRecommendationSection.id} onChange={(event) => selectRecommendationSection(event.target.value)}>
                {activeRecommendationOptions.map((section) => <option value={section.id} key={section.id}>{section.title}</option>)}
              </WorkbenchSelect>
              <span className="recommendation-count">{selectedRecommendationCount} 条</span>
              <button className="chip-button" type="button" onClick={() => onLoadRecommendations({ refreshAnime: true, animeOnly: activeView === "anime" })} disabled={loadingRecommendations}>{loadingRecommendations ? "加载中…" : "刷新片单"}</button>
            </div>
          </div>
          {activeView === "anime" && <p className="media-updates-scale" role="status">
            {animeRecommendationInfo?.loading ? "正在更新动漫推荐…" : animeRecommendationInfo?.error || (animeRecommendationInfo?.generatedAt ? `Bangumi 榜单 · TMDB 中文资料优先 · 更新于 ${new Date(animeRecommendationInfo.generatedAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false })} · 每 15 分钟刷新` : "正在加载动漫推荐…")}
            {animeRecommendationInfo?.metadataNote && ` · ${animeRecommendationInfo.metadataNote}`}
            {animeRecommendationInfo?.stale && " · 更新失败，显示上次缓存"}
            {animeRecommendationInfo?.warnings?.length > 0 && ` · ${animeRecommendationInfo.warnings.join("；")}`}
            {recommendationMode === "rising" && " · 放送排期不代表播放平台已更新"}
          </p>}
          {activeView !== "anime" && !loadingRecommendations && tmdbRecommendationStatus && <p className="media-updates-scale" role="status">{tmdbRecommendationStatus}</p>}
          <div className="tmdb-section">
            <div className="tmdb-feed" key={`${activeView}-${recommendationMode}-${selectedRecommendationId}`}>
              {!selectedRecommendationCount && !loadingRecommendations && !(activeView === "anime" ? animeRecommendationInfo?.error : tmdbRecommendationStatus) && <p className="empty">{activeView === "anime" && recommendationMode === "rising" && !animeRecommendationInfo?.warnings?.length ? "今日暂无放送排期。" : "暂无片单，稍后点刷新片单重试。"}</p>}
              {visibleRecommendationItems.map((item) => (
                <div className="media-feed-card" role="button" tabIndex={0} key={`${selectedRecommendationSection.id}-${item.tmdbId || item.id || item.title}`} onClick={() => onImportTmdb(item)} onKeyDown={(event) => { if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); onImportTmdb(item); } }}>
                  <MediaGallery item={item} posterOnly={compact || (activeView === "tv" && recommendationMode === "personal")} />
                  <div className="media-feed-copy">
                  <strong className="media-feed-title">{mediaTitle(item)}</strong>
                  <span className="media-air">{mediaAirText(item)}</span>
                  <small className="media-meta">{[item.year, item.type || "剧集", item.platform || "TMDB", item.bangumiScore > 0 ? `Bangumi ${item.bangumiScore.toFixed(1)} 分` : ""].filter(Boolean).join(" / ")}</small>
                  <small className="media-recommendation-reason">
                    {activeView === "anime" ? (recommendationMode === "hot" ? "当季新番热度榜" : recommendationMode === "high" ? "Bangumi 高分作品" : recommendationMode === "rising" ? "今日放送排期" : "本季度首播新番") : recommendationMode === "hot" ? "近期讨论度较高" : recommendationMode === "high" ? "高分作品，适合收藏" : recommendationMode === "rising" ? "近期值得关注" : "根据你的观影片单精选"}
                  </small>
                  <details className="media-summary-details" onClick={(event) => event.stopPropagation()}><summary>简介</summary><p className="media-summary">{mediaDescription(item)}</p></details>
                  </div>
                </div>
              ))}
            </div>
            {selectedRecommendationCount > 20 && (
              <button className="recommendation-expand chip-button" type="button" onClick={() => setRecommendationExpanded((value) => !value)}>
                {recommendationExpanded ? "收起其余" : `展开其余 ${selectedRecommendationCount - 20} 条`}
              </button>
            )}
          </div>
        </section>
      )}
    </section>
  );
}

function ConsultationForm({ onSave, editing, onCancel }) {
  const item = editing?.kind === "consultation" ? editing.item : null;
  const ratingTouched = useRef(false);
  useEffect(() => { ratingTouched.current = false; }, [item?.id]);

  function submit(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const title = String(data.get("title") || "").trim();
    if (!title) return;
    onSave({
      id: item?.id || crypto.randomUUID(),
      title,
      type: String(data.get("type") || "剧集"),
      status: String(data.get("status") || "想看的剧"),
      rating: String(data.get("rating") || ""),
      ratingOverride: ratingTouched.current || !item && data.get("rating")
        ? { mode: "manual", value: String(data.get("rating") || ""), updatedAt: Date.now() }
        : item?.ratingOverride,
      platform: String(data.get("platform") || ""),
      year: String(data.get("year") || ""),
      nextAirDate: String(data.get("nextAirDate") || ""),
      airTime: String(data.get("airTime") || ""),
      season: String(data.get("season") || "1"),
      currentEpisode: String(data.get("currentEpisode") || ""),
      updateEpisodes: String(data.get("updateEpisodes") || ""),
      totalEpisodes: String(data.get("totalEpisodes") || ""),
      posterUrl: String(data.get("posterUrl") || ""),
      watchedDate: String(data.get("watchedDate") || ""),
      review: String(data.get("review") || ""),
      tags: splitTags(data.get("tags")),
      note: String(data.get("note") || ""),
      time: item?.time || nowText(),
    });
    event.currentTarget.reset();
    onCancel?.();
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{item ? "编辑观影" : "新增观影"}</h2>
        {item && <button className="chip-button" type="button" onClick={onCancel}>取消编辑</button>}
      </div>
      <form className="stack-form" onSubmit={submit}>
        <input name="title" defaultValue={item?.title || ""} placeholder="剧名 / 电影名 / 动漫名" required />
        <div className="inline-fields">
          <WorkbenchSelect name="status" defaultValue={item?.status || "想看的剧"}>{consultationStatuses.map((item) => <option key={item}>{item}</option>)}</WorkbenchSelect>
          <WorkbenchSelect name="type" defaultValue={item?.type || "剧集"}><option>剧集</option><option>电影</option><option>动漫</option><option>纪录片</option><option>综艺</option></WorkbenchSelect>
        </div>
        <div className="inline-fields">
          <input name="year" defaultValue={item?.year || ""} placeholder="年份，例如 2026" />
          <input name="platform" defaultValue={item?.platform || item?.source || ""} placeholder="平台 / 来源" />
        </div>
        <div className="inline-fields">
          <input name="nextAirDate" type="date" defaultValue={item?.nextAirDate || ""} />
          <input name="airTime" type="time" defaultValue={item?.airTime || ""} />
        </div>
        <div className="inline-fields">
          <input name="season" defaultValue={item?.season || "1"} placeholder="第几季" />
          <input name="currentEpisode" defaultValue={item?.currentEpisode || ""} placeholder="当前集数" />
        </div>
        <input name="updateEpisodes" defaultValue={item?.updateEpisodes || ""} placeholder="本次更新集数，例如 9,10 或 9-10" />
        <div className="inline-fields">
          <WorkbenchSelect name="rating" defaultValue={item?.rating || ""} onChange={() => { ratingTouched.current = true; }}>
            <option value="">暂不评分</option>
            <option value="10">10 分</option>
            <option value="9">9 分</option>
            <option value="8">8 分</option>
            <option value="7">7 分</option>
            <option value="6">6 分</option>
            <option value="5">5 分</option>
            <option value="4">4 分及以下</option>
          </WorkbenchSelect>
          <input name="watchedDate" type="date" defaultValue={item?.watchedDate || ""} />
        </div>
        <div className="inline-fields">
          <input name="totalEpisodes" defaultValue={item?.totalEpisodes || ""} placeholder="总集数" />
          <input name="posterUrl" defaultValue={item?.posterUrl || ""} placeholder="海报图片链接，可选" />
        </div>
        <input name="tags" defaultValue={(item?.tags || []).join(",")} placeholder="类型标签，例如 修仙,悬疑,科幻" />
        <textarea name="review" rows="4" defaultValue={item?.review || item?.conclusion || ""} placeholder="评价、打分理由、推荐点或避雷点" />
        <input name="note" defaultValue={item?.note || item?.nextAction || ""} placeholder="下一步，例如 看第 3 集 / 等第二季 / 补原著" />
        <button type="submit">{item ? "保存修改" : "保存观影"}</button>
      </form>
    </section>
  );
}

function ConsultationList({ consultations, onDelete, onEdit }) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const filteredConsultations = consultations.filter((item) =>
    (status === "all" || item.status === status) &&
    itemMatchesQuery(item, query, ["title", "type", "status", "rating", "platform", "tags", "review", "note", "source", "conclusion"]),
  );

  return (
    <section className="panel">
      <div className="panel-head"><h2>观影记录</h2><span className="tag">{filteredConsultations.length}/{consultations.length} 部</span></div>
      <div className="filter-panel">
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索剧名、评价、平台、标签" />
        <WorkbenchSelect value={status} onChange={(event) => setStatus(event.target.value)}>
          <option value="all">全部分类</option>
          {consultationStatuses.map((item) => <option key={item}>{item}</option>)}
        </WorkbenchSelect>
      </div>
      <div className="record-list">
        {consultations.length === 0 && <p className="empty">还没有观影记录，先添加一部想看的剧。</p>}
        {consultations.length > 0 && filteredConsultations.length === 0 && <p className="empty">没有匹配的观影记录。</p>}
        {filteredConsultations.map((item) => (
          <article className="record" key={item.id}>
            <div className="record-head"><strong>{mediaTitle(item)}</strong><span>{item.status || "想看的剧"}</span></div>
            <p className="record-meta">{[item.year, item.type || "剧集", item.rating ? `${item.rating} 分` : "", ...Object.entries(item.seasonRatings || {}).map(([season, rating]) => `第 ${season} 季 ${rating} 分`), item.imdbRating ? `IMDb ${item.imdbRating}` : "", item.tmdbRating ? `TMDB ${item.tmdbRating}` : "", item.platform || item.source, item.nextAirDate ? `更新 ${item.nextAirDate}${hasLiveClock(item.airTime) ? ` ${item.airTime}` : ""}` : "", item.updateEpisodes ? `更新第 ${item.updateEpisodes} 集` : "", item.currentEpisode ? `当前第 ${item.currentEpisode} 集` : "", item.totalEpisodes ? `共 ${item.totalEpisodes} 集` : "", item.watchedDate, ...visibleMediaTags(item.tags)].filter(Boolean).join(" · ")}</p>
            {(item.review || item.conclusion) && <p><strong>评价：</strong>{mediaDescription(item)}</p>}
            {(item.note || item.nextAction) && <p><strong>后续：</strong>{item.note || item.nextAction}</p>}
            <div className="record-actions">
              <button type="button" onClick={() => onEdit(item)}>编辑</button>
              <button type="button" onClick={() => onDelete(item.id)}>删除</button>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}

function WaterGlass({ percent = 65 }) {
  const id = useId().replace(/:/g, "");
  const level = 139 - Math.max(0, Math.min(100, percent)) * 1.06;
  return <svg className="water-glass" viewBox="0 0 120 160" fill="none" aria-hidden="true">
    <defs>
      <linearGradient id={`${id}-glass`} x1="19" y1="80" x2="101" y2="80" gradientUnits="userSpaceOnUse"><stop stopColor="#8cabbc" stopOpacity=".4" /><stop offset=".08" stopColor="#fff" stopOpacity=".9" /><stop offset=".23" stopColor="#ddecf2" stopOpacity=".18" /><stop offset=".55" stopColor="#fff" stopOpacity=".04" /><stop offset=".83" stopColor="#b1ccd9" stopOpacity=".22" /><stop offset=".95" stopColor="#fff" stopOpacity=".75" /><stop offset="1" stopColor="#7898ac" stopOpacity=".45" /></linearGradient>
      <linearGradient id={`${id}-water`} x1="23" y1="80" x2="97" y2="80" gradientUnits="userSpaceOnUse"><stop stopColor="#258ab8" stopOpacity=".85" /><stop offset=".16" stopColor="#70d7ed" stopOpacity=".7" /><stop offset=".48" stopColor="#53c5e5" stopOpacity=".8" /><stop offset=".8" stopColor="#2d9dcd" stopOpacity=".85" /><stop offset="1" stopColor="#247ba9" stopOpacity=".9" /></linearGradient>
      <linearGradient id={`${id}-surface`} x1="60" y1="-6" x2="60" y2="6" gradientUnits="userSpaceOnUse"><stop stopColor="#d6f8ff" stopOpacity=".95" /><stop offset="1" stopColor="#56b7d8" stopOpacity=".9" /></linearGradient>
      <linearGradient id={`${id}-base`} x1="60" y1="132" x2="60" y2="149" gradientUnits="userSpaceOnUse"><stop stopColor="#a9c7d5" stopOpacity=".2" /><stop offset=".5" stopColor="#fff" stopOpacity=".85" /><stop offset=".76" stopColor="#94b7c8" stopOpacity=".55" /><stop offset="1" stopColor="#fff" stopOpacity=".9" /></linearGradient>
      <radialGradient id={`${id}-shadow`}><stop stopColor="#537587" stopOpacity=".22" /><stop offset="1" stopColor="#537587" stopOpacity="0" /></radialGradient>
      <clipPath id={`${id}-inside`}><path d="M24 24Q60 34 96 24L91 132Q90 141 60 142Q30 141 29 132Z" /></clipPath>
    </defs>
    <ellipse cx="60" cy="151" rx="46" ry="7" fill={`url(#${id}-shadow)`} />
    <path d="M19 22Q60 10 101 22L95 135Q94 148 60 149Q26 148 25 135Z" fill={`url(#${id}-glass)`} stroke="#9db7c5" strokeOpacity=".7" strokeWidth=".8" />
    <g clipPath={`url(#${id}-inside)`}>
      {percent > 0 && <g className="water-glass-liquid" style={{ transform: `translateY(${level}px)` }}>
        <path d="M17 0Q60 12 103 0V150H17Z" fill={`url(#${id}-water)`} />
        <ellipse cx="60" cy="0" rx="43" ry="6" fill={`url(#${id}-surface)`} stroke="#d2f5fc" strokeOpacity=".8" strokeWidth=".8" />
        <path d="M27-1Q56-8 86-2" stroke="#fff" strokeOpacity=".85" strokeWidth="1.2" strokeLinecap="round" />
        <path d="M35 13Q38 59 38 102M85 12Q82 59 82 108" stroke="#c8f5ff" strokeOpacity=".24" strokeWidth="1.2" />
      </g>}
      <path d="M29 35L33 126" stroke="#fff" strokeWidth="5" strokeLinecap="round" opacity=".68" />
      <path d="M36 38L39 89" stroke="#fff" strokeWidth="1.4" strokeLinecap="round" opacity=".65" />
      <path d="M92 40L88 128" stroke="#fff" strokeWidth="2" strokeLinecap="round" opacity=".5" />
      <path d="M78 51h8M78 73h5M77 95h8M77 117h5" stroke="#45718a" strokeOpacity=".45" strokeWidth="1" strokeLinecap="round" />
    </g>
    <path d="M25 132Q60 148 95 132L94 138Q92 148 60 149Q28 148 26 138Z" fill={`url(#${id}-base)`} />
    <path d="M29 137Q60 148 91 137" stroke="#fff" strokeOpacity=".8" strokeWidth="1.4" />
    <ellipse cx="60" cy="22" rx="41" ry="8" fill="#f5fcff" fillOpacity=".12" stroke="#9db7c5" strokeOpacity=".8" strokeWidth="1" />
    <ellipse cx="60" cy="21.5" rx="38" ry="5.5" stroke="#fff" strokeOpacity=".95" strokeWidth="1.4" />
    <path d="M20 24Q60 39 100 24" stroke="#fff" strokeOpacity=".9" strokeWidth="1.4" />
  </svg>;
}

function WaterCupIcon({ cups = 1 }) {
  return <span className="water-cups-icon" aria-hidden="true">{Array.from({ length: cups }, (_, index) => <WaterGlass key={index} />)}</span>;
}

function DietTracker({ view = "water", records, waterTarget, onAddWater, onAddMeal, onDelete, onSaveTarget }) {
  const [meal, setMeal] = useState("早餐");
  const [foodInput, setFoodInput] = useState("");
  const mealForm = useRef(null);
  const target = Number(waterTarget) || defaultWaterTarget;
  const todayRecords = records.filter((item) => item.date === todayKey());
  const waterRecords = todayRecords.filter((item) => item.type === "water");
  const mealRecords = todayRecords.filter((item) => item.type === "meal");
  const waterTotal = waterRecords.reduce((sum, item) => sum + Number(item.amount || 0), 0);
  const calorieTotal = mealRecords.reduce((sum, item) => sum + Number(item.calories || 0), 0);
  const percent = Math.min(100, Math.round((waterTotal / target) * 100));
  const remaining = Math.max(0, target - waterTotal);
  const targetCups = Math.ceil(target / cupSize);
  const estimate = estimateMealCalories(foodInput);
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = new Date();
    date.setDate(date.getDate() - (6 - index));
    const dateKey = todayKey(date);
    const total = records
      .filter((item) => item.type === "water" && item.date === dateKey)
      .reduce((sum, item) => sum + Number(item.amount || 0), 0);
    const calories = records.filter((item) => item.type === "meal" && item.date === dateKey).reduce((sum, item) => sum + Number(item.calories || 0), 0);
    return { dateKey, label: index === 6 ? "今天" : `${date.getMonth() + 1}/${date.getDate()}`, total, calories };
  });

  function addCustomCups() {
    const value = Number(window.prompt("输入喝水杯数", "1"));
    if (Number.isFinite(value) && value > 0) onAddWater(value);
  }

  function saveTarget(event) {
    event.preventDefault();
    const value = Number(new FormData(event.currentTarget).get("target"));
    if (Number.isFinite(value) && value >= cupSize) onSaveTarget(value);
  }

  function submitMeal(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const titleInput = String(data.get("title") || "").trim();
    const manualCalories = Number(data.get("calories") || 0);
    const estimated = estimateMealCalories(titleInput);
    const calories = manualCalories || estimated.calories;
    const title = titleInput || `${meal}热量`;
    if (!Number.isFinite(calories) || calories <= 0) return;
    onAddMeal({ meal, title, calories, matchedFoods: estimated.matched.map((item) => item.name) });
    setFoodInput("");
    event.currentTarget.reset();
  }

  return (
    <section className="diet-shell">
      {view === "water" && (
      <section className="diet-card water-card">
        <div className="panel-head">
          <h2>喝水打卡</h2>
          <span className="tag">目标 {targetCups} 杯</span>
        </div>
        <div className="water-summary">
          <div className="water-gauge" role="progressbar" aria-label={`今日饮水 ${waterTotal} 毫升，目标 ${target} 毫升`} aria-valuemin={0} aria-valuemax={target} aria-valuenow={Math.min(waterTotal, target)} aria-valuetext={`${waterTotal} / ${target} ml`}>
            <div className="water-gauge-cup" style={{ "--water-level": `${percent}%` }} aria-hidden="true"><WaterGlass percent={percent} /></div>
          </div>
          <div className="water-copy">
            <p className="water-amount"><strong>{waterTotal.toLocaleString()}</strong><span>ml</span></p>
            <p className="water-target-copy">目标 {target.toLocaleString()} ml <span>· {percent}%</span></p>
            <small className={`water-completion ${remaining === 0 ? "is-complete" : ""}`}>{remaining === 0 ? <><svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m3.5 8 3 3 6-6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>今日目标已达成</> : `还差 ${remaining.toLocaleString()} ml`}</small>
          </div>
        </div>
        <div className="water-actions">
          {[1, 2, 3].map((cups) => (
            <button type="button" key={cups} onClick={() => onAddWater(cups)} aria-label={`记录 ${cups} 杯水，${cups * cupSize} 毫升`}>
              <WaterCupIcon cups={cups} />
              <strong>{cups} 杯</strong><small>+{cups * cupSize} ml</small>
            </button>
          ))}
          <button className="water-custom-action" type="button" onClick={addCustomCups}>
            <svg className="water-custom-icon" viewBox="0 0 40 48" fill="none" aria-hidden="true"><path d="M20 14v20M10 24h20" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
            <strong>自定义</strong><small>按杯数</small>
          </button>
        </div>
        <form className="water-target-form" onSubmit={saveTarget}>
          <label>
            <span>每日目标</span>
            <input name="target" type="number" min={cupSize} step={cupSize} defaultValue={target} />
            <small>ml</small>
          </label>
          <button type="submit">保存</button>
        </form>
        <div className="diet-log-list">
          {waterRecords.length === 0 && <p className="empty">还没有喝水记录。</p>}
          {waterRecords.slice(0, 3).map((item) => (
            <div className="diet-log-row" key={item.id}>
              <span>💧 {item.cups || Number(item.amount || 0) / cupSize} 杯 <small>{item.amount} ml · {item.time}</small></span>
              <button type="button" onClick={() => onDelete(item.id)}>删除</button>
            </div>
          ))}
        </div>
        <WeeklyChart title="近 7 天喝水趋势" days={days} series={[{ key: "total", label: "饮水量" }]} unit="ml" target={target}
          summary={`已记录 ${days.filter((day) => day.total > 0).length} 天 · 达标 ${days.filter((day) => day.total >= target).length} 天 · 日均 ${Math.round(days.reduce((sum, day) => sum + day.total, 0) / 7)} ml（按 7 天）`} />
      </section>
      )}

      {view === "calories" && (
      <section className="diet-card meal-card">
        <div className="panel-head">
          <h2>热量统计</h2>
          <span className="tag">今日 {calorieTotal} kcal</span>
        </div>
        <MealBreakdown records={mealRecords} />
        <div className="meal-tabs">
          {["早餐", "午餐", "晚餐", "加餐"].map((item) => (
            <button className={meal === item ? "active" : ""} type="button" key={item} onClick={() => setMeal(item)}>{item}</button>
          ))}
        </div>
        <FoodPhoto onUseEstimate={(result) => {
          setFoodInput(result.title);
          mealForm.current.elements.calories.value = String(result.totalCalories);
          mealForm.current.scrollIntoView({ block: "center", behavior: "auto" });
          mealForm.current.elements.calories.focus({ preventScroll: true });
        }} />
        <form ref={mealForm} className="meal-form" onSubmit={submitMeal}>
          <input name="title" value={foodInput} onChange={(event) => setFoodInput(event.target.value)} placeholder="食物名称，可不填" />
          <input name="calories" type="number" min="1" inputMode="numeric" placeholder={`${meal} kcal`} />
          <small>{estimate.calories ? `已估算 ${estimate.calories} kcal · ${estimate.matched.map((item) => item.name).join("、")}；也可以直接改右侧热量` : `直接输入 ${meal} 热量即可，食物名称可选`}</small>
          <button type="submit">添加{meal}热量</button>
        </form>
        <div className="diet-log-list">
          {mealRecords.length === 0 && <p className="empty">今天还没有饮食记录。</p>}
          {mealRecords.map((item) => (
            <div className="diet-log-row" key={item.id}>
              <span>{item.meal} · {item.title} <small>{item.calories} kcal · {item.matchedFoods?.length ? `已识别 ${item.matchedFoods.join("、")} · ` : ""}{item.time}</small></span>
              <button type="button" onClick={() => onDelete(item.id)}>删除</button>
            </div>
          ))}
        </div>
        <WeeklyChart title="近 7 天摄入趋势" days={days} series={[{ key: "calories", label: "摄入热量" }]} unit="kcal"
          summary={`近 7 天共 ${days.reduce((sum, day) => sum + day.calories, 0)} kcal · 已记录 ${days.filter((day) => day.calories > 0).length} 天`} />
      </section>
      )}
    </section>
  );
}


const exerciseTypes = [
  { id: 'running', label: '跑步', icon: '/assets-icons/thiings/sport/running.webp', calPerMin: 12 },
  { id: 'walking', label: '散步', icon: '/assets-icons/thiings/sport/walking.webp', calPerMin: 4 },
  { id: 'gym', label: '健身', icon: '/assets-icons/thiings/sport/dumbbell.webp', calPerMin: 8 },
  { id: 'table-tennis', label: '乒乓球', icon: '/assets-icons/thiings/sport/table-tennis-paddle.webp', calPerMin: 6 },
  { id: 'badminton', label: '羽毛球', icon: '/assets-icons/thiings/sport/badminton-shuttlecock.webp', calPerMin: 8 },
  { id: 'yoga', label: '瑜伽', icon: '/assets-icons/thiings/sport/yoga-mat.webp', calPerMin: 5 },
];

const legacyExerciseTypes = {
  swimming: { id: 'swimming', label: '游泳', icon: '/assets-icons/thiings/sport/swimming.webp', calPerMin: 10 },
  cycling: { id: 'cycling', label: '骑行', icon: '/assets-icons/thiings/sport/bicycle.webp', calPerMin: 9 },
};

function exerciseTypeForRecord(record) {
  if (record?.type === 'other') return exerciseTypes.find((item) => item.id === 'table-tennis');
  const type = exerciseTypes.find((item) => item.id === record?.type);
  if (type) return type;
  return legacyExerciseTypes[record?.type] || {
    id: record?.type || 'legacy',
    label: record?.label || '其他运动',
    icon: record?.icon || '/assets-icons/thiings/sport/gold-medal.webp',
    calPerMin: 6,
  };
}

function SubscriptionBoard({ androidApp, items = [], onAdd, onUpdate, onDelete }) {
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const formHeadingRef = useRef(null);
  const editButtonRef = useRef(null);
  const [title, setTitle] = useState("");
  const [price, setPrice] = useState("");
  const [purchaseType, setPurchaseType] = useState("订阅会员");
  const [purchaseDate, setPurchaseDate] = useState(todayKey());
  const [billingCycle, setBillingCycle] = useState("每月");
  const [endDate, setEndDate] = useState("");
  const [balance, setBalance] = useState("");
  const [billingDay, setBillingDay] = useState("1");
  const [usageNote, setUsageNote] = useState("");
  const [formIcon, setFormIcon] = useState("thiings-subscribe:credit-card");
  const [showIconPicker, setShowIconPicker] = useState(false);
  const records = Array.isArray(items) ? items : [];
  const subscriptionCount = records.filter((item) => item.purchaseType === "订阅会员").length;
  const permanentCount = records.filter((item) => item.purchaseType === "永久会员").length;
  const totalAmount = records.filter((item) => item.purchaseType !== "手机话费").reduce((sum, item) => sum + (Number(item.price) || 0), 0);
  const isPhoneFee = purchaseType === "手机话费";
  const draftProjection = isPhoneFee ? phoneFeeProjection({ price, balance: balance === "" ? NaN : balance, billingDay, purchaseDate }, todayKey()) : null;
  const formTitle = isPhoneFee ? (editingId ? "编辑话费" : "添加话费计算") : (editingId ? "编辑订阅" : "添加订阅");

  useLayoutEffect(() => {
    if (showForm) {
      formHeadingRef.current?.focus({ preventScroll: true });
      formHeadingRef.current?.scrollIntoView({ block: "center", behavior: "auto" });
    } else {
      if (editButtonRef.current?.isConnected) {
        editButtonRef.current.focus({ preventScroll: true });
        editButtonRef.current.closest(".subscription-row")?.scrollIntoView({ block: "center", behavior: "auto" });
      }
      editButtonRef.current = null;
    }
  }, [showForm, editingId]);

  function resetForm() {
    setShowForm(false);
    setEditingId(null);
    setTitle("");
    setPrice("");
    setPurchaseType("订阅会员");
    setPurchaseDate(todayKey());
    setBillingCycle("每月");
    setEndDate("");
    setBalance("");
    setBillingDay("1");
    setUsageNote("");
    setFormIcon("thiings-subscribe:credit-card");
    setShowIconPicker(false);
  }

  function startEdit(item, button) {
    editButtonRef.current = button;
    setEditingId(item.id);
    setTitle(item.title || "");
    setPrice(item.price == null ? "" : String(item.price));
    setPurchaseType(item.purchaseType || "订阅会员");
    setPurchaseDate(item.purchaseDate || todayKey());
    setBillingCycle(item.billingCycle || "每月");
    setEndDate(item.endDate || "");
    setBalance(item.balance == null ? "" : String(item.balance));
    setBillingDay(String(item.billingDay || 1));
    setUsageNote(item.usageNote || "");
    setFormIcon(item.icon || "thiings-subscribe:credit-card");
    setShowIconPicker(false);
    setShowForm(true);
  }

  function handleSubmit(event) {
    event.preventDefault();
    const values = {
      title: title.trim(),
      price: Number(price) || 0,
      purchaseType,
      purchaseDate,
      billingCycle: purchaseType === "订阅会员" ? billingCycle : "",
      endDate: purchaseType === "订阅会员" ? endDate : "",
      usageNote: usageNote.trim(),
      icon: formIcon,
      ...(isPhoneFee ? { balance: Number(balance), billingDay: Number(billingDay) } : {}),
    };
    if (editingId) onUpdate(editingId, values);
    else onAdd(values);
    resetForm();
  }

  function subscriptionStatus(item) {
    if (item.purchaseType === "永久会员") return "永久有效";
    if (!item.endDate) return "未设置结束日期";
    const days = Math.ceil((new Date(`${item.endDate}T23:59:59`) - new Date()) / 86400000);
    if (days < 0) return "已结束";
    if (days === 0) return "今天结束";
    return `剩余 ${days} 天`;
  }

  function sortSubscriptionRecords(a, b) {
    return String(a.endDate || "9999-12-31").localeCompare(String(b.endDate || "9999-12-31")) || String(b.purchaseDate || "").localeCompare(String(a.purchaseDate || ""));
  }

  function sortPermanentRecords(a, b) {
    return String(b.purchaseDate || "").localeCompare(String(a.purchaseDate || ""));
  }

  const subscriptionItems = records.filter((item) => item.purchaseType !== "永久会员" && item.purchaseType !== "手机话费").sort(sortSubscriptionRecords);
  const permanentItems = records.filter((item) => item.purchaseType === "永久会员").sort(sortPermanentRecords);
  const phoneItems = records.filter((item) => item.purchaseType === "手机话费");

  const subscriptionForm = showForm && (
        <form className="asset-form subscription-form" aria-label={formTitle} onSubmit={handleSubmit}>
          <div className="asset-form-head">
            <h3 ref={formHeadingRef} tabIndex={-1}>{formTitle}</h3>
            <button type="button" onClick={resetForm}>取消</button>
          </div>
          <label className="subscription-field">
            <span>标题</span>
            <div className="asset-name-row">
              <input value={title} onChange={(event) => setTitle(event.target.value)} placeholder={isPhoneFee ? "例如：主卡话费" : "例如：视频会员"} required />
              <button type="button" className="asset-icon-btn" aria-label="更换订阅图标" aria-expanded={showIconPicker} onClick={() => setShowIconPicker(!showIconPicker)}>
                <span className="asset-icon-preview"><AssetIcon name={formIcon} size={34} /></span>
                <span className="asset-icon-edit">📷</span>
              </button>
            </div>
          </label>
          {showIconPicker && (
            <div className="asset-icon-picker">
              <div className="asset-icon-picker-head">
                <strong>选择图标</strong>
                <button type="button" onClick={() => setShowIconPicker(false)}>×</button>
              </div>
              <div className="asset-icon-grid">
                {subscriptionIconCategories[0].icons.map((icon) => (
                  <button type="button" key={icon} className={`asset-icon-cell ${formIcon === icon ? "selected" : ""}`} onClick={() => { setFormIcon(icon); setShowIconPicker(false); }}><AssetIcon name={icon} size={36} /></button>
                ))}
              </div>
            </div>
          )}
          <label className="subscription-field">
            <span>{isPhoneFee ? "每月套餐费（元）" : "价格"}</span>
            <input value={price} onChange={(event) => setPrice(event.target.value)} type="number" min={isPhoneFee ? "0.01" : "0"} step="0.01" inputMode="decimal" placeholder={isPhoneFee ? "例如：59" : "请输入价格"} required />
          </label>
          <div className="asset-form-row">
            <label className="subscription-field">
              <span>{isPhoneFee ? "记录类型" : "购买类型"}</span>
              <WorkbenchSelect value={purchaseType} onChange={(event) => { setPurchaseType(event.target.value); if (event.target.value === "手机话费") setFormIcon("thiings-subscribe:sim-card"); }}>
                <option value="订阅会员">订阅会员</option>
                <option value="永久会员">永久会员</option>
                <option value="手机话费">手机话费</option>
              </WorkbenchSelect>
            </label>
            <label className="subscription-field">
              <span>{isPhoneFee ? "余额确认日期" : "购买日期"}</span>
              <input value={purchaseDate} onChange={(event) => setPurchaseDate(event.target.value)} type="date" max={isPhoneFee ? todayKey() : undefined} required />
            </label>
          </div>
          {isPhoneFee && <>
            <div className="asset-form-row">
              <label className="subscription-field"><span>话费余额（元）</span><input value={balance} onChange={(event) => setBalance(event.target.value)} type="number" min="0" step="0.01" inputMode="decimal" placeholder="运营商显示的可用余额" required /></label>
              <label className="subscription-field"><span>每月扣费日</span><input value={billingDay} onChange={(event) => setBillingDay(event.target.value)} type="number" min="1" max="31" step="1" inputMode="numeric" required /></label>
            </div>
            <p className="subscription-phone-note">余额按确认日当天已结算后的数值填写，从下一次扣费开始计算；当月没有该日时按月末扣费。仅估算固定套餐费，不含额外消费，充值后请更新余额和日期。</p>
            {draftProjection && <p className="subscription-phone-preview" role="status">预计在 {draftProjection.rechargeDate} 扣费前需要充值</p>}
          </>}
          {purchaseType === "订阅会员" && (
            <div className="asset-form-row">
              <label className="subscription-field">
                <span>购买周期</span>
                <WorkbenchSelect value={billingCycle} onChange={(event) => setBillingCycle(event.target.value)}>
                  <option value="每月">每月</option>
                  <option value="每季">每季</option>
                  <option value="每年">每年</option>
                </WorkbenchSelect>
              </label>
              <label className="subscription-field">
                <span>订阅结束日期</span>
                <input value={endDate} onChange={(event) => setEndDate(event.target.value)} type="date" min={purchaseDate} required />
              </label>
            </div>
          )}
          <label className="subscription-field">
            <span>{isPhoneFee ? "话费备注" : "订阅使用情况说明"}</span>
            <textarea value={usageNote} onChange={(event) => setUsageNote(event.target.value)} rows={3} placeholder={isPhoneFee ? "例如：主卡 / 副卡 / 不含额外流量费" : "例如：家人共用 / 已取消自动续费 / 主要看综艺"} />
          </label>
          <button type="submit" className="asset-submit">{editingId ? "保存修改" : isPhoneFee ? "保存话费" : "保存订阅"}</button>
        </form>
  );

  function renderSubscriptionRow(item) {
    const phone = item.purchaseType === "手机话费" ? phoneFeeProjection(item, todayKey()) : null;
    return (
      <div className="subscription-row" key={item.id}>
        <RecordRow androidApp={androidApp} subscription item={item} editing={showForm && editingId === item.id} onEdit={startEdit}
          onDelete={() => { onDelete(item.id); if (editingId === item.id) resetForm(); }}>
          <span className="subscription-icon"><AssetIcon name={item.icon || "thiings-subscribe:credit-card"} size={32} /></span>
          <div className="subscription-info">
            <strong>{item.title}</strong>
            <small>{phone ? `预计余额 ¥${phone.estimatedBalance.toFixed(2)} · 每月 ${item.billingDay} 日扣费` : `${item.purchaseType}${item.billingCycle ? ` · ${item.billingCycle}` : ""} · 购买于 ${item.purchaseDate}`}</small>
            <span>{phone ? `${phone.daysRemaining < 0 ? "已到充值时间" : phone.daysRemaining === 0 ? "今天需充值" : `距充值 ${phone.daysRemaining} 天`} · ${phone.rechargeDate} 扣费前充值` : item.purchaseType === "手机话费" ? "请补全话费余额与套餐信息" : `${subscriptionStatus(item)}${item.endDate ? ` · ${item.endDate}` : ""}`}</span>
            {phone && <small>余额确认于 {item.purchaseDate} · 充值后请更新余额</small>}
            {item.usageNote && <small className="subscription-note">{item.usageNote}</small>}
          </div>
          <div className="subscription-price">¥{Number(item.price || 0).toLocaleString()}{item.purchaseType === "手机话费" && <small> / 月</small>}</div>
        </RecordRow>
        {editingId === item.id && subscriptionForm}
      </div>
    );
  }

  return (
    <section className="subscription-board">
      <div className="subscription-summary">
        <div><span>订阅会员</span><strong>{subscriptionCount}</strong><small>项</small></div>
        <div><span>永久会员</span><strong>{permanentCount}</strong><small>项</small></div>
        <div><span>订阅总金额</span><strong>¥{totalAmount.toLocaleString()}</strong></div>
        <div><span>累计记录</span><strong>{records.length}</strong><small>项</small></div>
      </div>
      <button className="asset-add-btn" type="button" onClick={() => { editButtonRef.current = null; resetForm(); setShowForm(true); }}>+ 添加订阅记录</button>
      <button className="asset-add-btn" type="button" onClick={() => { editButtonRef.current = null; resetForm(); setPurchaseType("手机话费"); setTitle("手机话费"); setFormIcon("thiings-subscribe:sim-card"); setShowForm(true); }}>+ 添加话费计算</button>
      {!editingId && subscriptionForm}
      <div className="subscription-list">
        {records.length === 0 && <p className="empty">还没有记录，可以添加订阅或话费计算。</p>}
        {phoneItems.length > 0 && <section className="subscription-group"><h3>手机话费</h3>{phoneItems.map(renderSubscriptionRow)}</section>}
        {subscriptionItems.length > 0 && (
          <section className="subscription-group">
            <h3>订阅会员</h3>
            {subscriptionItems.map(renderSubscriptionRow)}
          </section>
        )}
        {permanentItems.length > 0 && (
          <section className="subscription-group">
            <h3>永久会员</h3>
            {permanentItems.map(renderSubscriptionRow)}
          </section>
        )}
      </div>
    </section>
  );
}

function isTableTennisRecord(record) {
  return record?.type === 'other' || record?.type === 'table-tennis';
}

function isTableTennisType(type) {
  return type === 'other' || type === 'table-tennis';
}

function parseTableTennisScore(value) {
  const match = String(value || '').trim().match(/^(\d+)\s*[:：-]\s*(\d+)$/);
  if (!match) return null;
  const own = Number(match[1]);
  const opponent = Number(match[2]);
  if (!Number.isFinite(own) || !Number.isFinite(opponent)) return null;
  if (own === opponent) return null;
  return {
    own,
    opponent,
    result: own > opponent ? 'win' : 'loss',
    score: `${own}:${opponent}`,
  };
}

function exerciseResultLabel(result) {
  return result === 'win' ? '胜' : result === 'loss' ? '负' : '';
}

function tableTennisStats(records) {
  return (Array.isArray(records) ? records : []).reduce((stats, item) => {
    if (!isTableTennisRecord(item)) return stats;
    const result = item.result || parseTableTennisScore(item.score)?.result;
    if (result === 'win') stats.wins += 1;
    if (result === 'loss') stats.losses += 1;
    return stats;
  }, { wins: 0, losses: 0 });
}

function exerciseRecordMeta(item) {
  const type = exerciseTypeForRecord(item);
  const parts = [];
  if (Number(item?.distanceKm) > 0) parts.push(`${item.distanceKm} km`);
  if (Number(item?.duration) > 0) parts.push(`${item.duration} 分钟`);
  if (isTableTennisRecord(item)) {
    if (item.opponent) parts.push(`对手：${item.opponent}`);
    if (item.score) {
      const result = item.result || parseTableTennisScore(item.score)?.result;
      parts.push(`比分：${item.score}${exerciseResultLabel(result) ? `（${exerciseResultLabel(result)}）` : ''}`);
    }
  }
  if (item?.calories != null && item.calories !== '') parts.push(`${item.calories} kcal`);
  if (item?.time) parts.push(item.time);
  return parts.join(' · ') || type.label;
}

function ExerciseIcon({ src, loading = "lazy" }) {
  return String(src || "").startsWith("/") ? <img src={bundledAssetUrl(src)} alt="" width="48" height="48" loading={loading} /> : src;
}

function formatWeight(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number.toFixed(2) : '--';
}

function ExerciseTracker({ view = "weight", records, weightRecords, onAdd, onDelete, onAddWeight, onDeleteWeight, today = todayKey() }) {
  const [trendMetric, setTrendMetric] = useState('minutes');
  const [exerciseType, setExerciseType] = useState('running');
  const [distanceKm, setDistanceKm] = useState('');
  const [duration, setDuration] = useState('');
  const [calories, setCalories] = useState('');
  const [opponent, setOpponent] = useState('');
  const [score, setScore] = useState('');
  const [exerciseDateOverride, setExerciseDateOverride] = useState('');
  const [weightInput, setWeightInput] = useState('');
  const [weightDateOverride, setWeightDateOverride] = useState('');
  const exerciseDate = exerciseDateOverride || today;
  const weightDate = weightDateOverride || today;
  const selectedExerciseType = exerciseTypes.find((item) => item.id === exerciseType) || legacyExerciseTypes[exerciseType];
  const distanceValue = Number(distanceKm);
  const durationValue = Number(duration);
  const estimatedCalories = Number.isFinite(durationValue) && durationValue > 0
    ? Math.round(durationValue * (selectedExerciseType?.calPerMin || 6))
    : 0;
  const liveTableTennisScore = isTableTennisType(exerciseType) ? parseTableTennisScore(score) : null;
  const todayRecords = records.filter((item) => item.date === today);
  const todayTableTennisRecords = todayRecords.filter(isTableTennisRecord);
  const todayOtherExerciseRecords = todayRecords.filter((item) => !isTableTennisRecord(item));
  const todayMatchStats = tableTennisStats(todayRecords);
  const todayMatchCount = todayTableTennisRecords.length;
  const todayMatchMinutes = todayTableTennisRecords.reduce((sum, item) => sum + Number(item.duration || 0), 0);
  const todayDecidedMatches = todayMatchStats.wins + todayMatchStats.losses;
  const todayWinRate = todayDecidedMatches ? Math.round((todayMatchStats.wins / todayDecidedMatches) * 100) : 0;
  const selectedWeightRecord = [...weightRecords]
    .filter((item) => item.date === weightDate)
    .sort((a, b) => itemUpdatedAt(b) - itemUpdatedAt(a))[0];
  const todayCalories = todayRecords.reduce((sum, item) => sum + Number(item.calories || 0), 0);
  const todayMinutes = todayRecords.reduce((sum, item) => sum + Number(item.duration || 0), 0);
  const todayCakes = todayRecords.length;

  const days = Array.from({ length: 7 }, (_, index) => {
    const date = new Date();
    date.setDate(date.getDate() - (6 - index));
    const dk = todayKey(date);
    const dayRecords = records.filter((item) => item.date === dk);
    const dayWeightRecords = weightRecords.filter((item) => item.date === dk);
    const weightRecord = [...dayWeightRecords].sort((a, b) => itemUpdatedAt(b) - itemUpdatedAt(a))[0];
    const matchStats = tableTennisStats(dayRecords);
    return {
      dateKey: dk,
      label: index === 6 ? '今天' : `${date.getMonth() + 1}/${date.getDate()}`,
      minutes: dayRecords.reduce((s, i) => s + Number(i.duration || 0), 0),
      calories: dayRecords.reduce((s, i) => s + Number(i.calories || 0), 0),
      count: dayRecords.length,
      matchWins: matchStats.wins,
      matchLosses: matchStats.losses,
      matchCount: dayRecords.filter(isTableTennisRecord).length,
      matchUnknown: dayRecords.filter(isTableTennisRecord).length - matchStats.wins - matchStats.losses,
      weight: weightRecord?.weight > 0 ? Number(weightRecord.weight) : null,
      weightRecord,
    };
  });
  const weekDateKeys = new Set(days.map((day) => day.dateKey));
  const weekTableTennisRecords = records
    .filter((item) => weekDateKeys.has(item.date) && isTableTennisRecord(item))
    .sort((a, b) => `${b.date} ${b.time || ''}`.localeCompare(`${a.date} ${a.time || ''}`));
  const weekMatchStats = tableTennisStats(weekTableTennisRecords);
  const weekMatchCount = weekTableTennisRecords.length;
  const weekDecidedMatches = weekMatchStats.wins + weekMatchStats.losses;
  const weekWinRate = weekDecidedMatches ? Math.round((weekMatchStats.wins / weekDecidedMatches) * 100) : 0;
  const latestWeight = [...weightRecords].filter((item) => Number(item.weight) > 0).sort((a, b) => String(b.date).localeCompare(String(a.date)) || itemUpdatedAt(b) - itemUpdatedAt(a))[0];
  const recordedWeightDays = days.filter((day) => Number(day.weightRecord?.weight) > 0);
  const firstWeightDay = recordedWeightDays[0];
  const lastWeightDay = recordedWeightDays.at(-1);
  const weekWeightChange = recordedWeightDays.length > 1
    ? Math.round((Number(lastWeightDay.weightRecord.weight) - Number(firstWeightDay.weightRecord.weight)) * 100) / 100
    : null;

  function submitExercise(event) {
    event.preventDefault();
    const type = selectedExerciseType || exerciseTypes[0];
    const dur = Number(duration) || 0;
    if (dur <= 0) return;
    if ((exerciseType === 'running' || exerciseType === 'walking') && (!Number.isFinite(distanceValue) || distanceValue <= 0)) return;
    const parsedScore = isTableTennisType(exerciseType) ? parseTableTennisScore(score) : null;
    if (isTableTennisType(exerciseType) && !parsedScore) {
      const scoreInput = event.currentTarget.elements.score;
      scoreInput?.setCustomValidity('请填写不同的双方比分，例如 3:1');
      scoreInput?.reportValidity();
      return;
    }
    const cal = exerciseType === 'badminton'
      ? Math.round(dur * (type?.calPerMin || 8))
      : Number(calories) > 0 ? Number(calories) : estimatedCalories || Math.round(dur * (type?.calPerMin || 6));
    const item = {
      type: exerciseType,
      label: type?.label || exerciseType,
      icon: type?.icon || '/assets-icons/thiings/sport/gold-medal.webp',
      duration: dur,
      calories: cal,
    };
    if (isTableTennisType(exerciseType)) item.date = exerciseDate || today;
    if (exerciseType === 'running' || exerciseType === 'walking') {
      if (Number.isFinite(distanceValue) && distanceValue > 0) item.distanceKm = Math.round(distanceValue * 10) / 10;
    }
    if (isTableTennisType(exerciseType)) {
      item.opponent = String(opponent || '').trim();
      item.score = parsedScore.score;
      item.result = parsedScore.result;
    }
    onAdd(item);
    setDistanceKm('');
    setDuration('');
    setCalories('');
    setOpponent('');
    setScore('');
    setExerciseDateOverride('');
  }

  function selectExerciseType(typeId) {
    setExerciseType(typeId);
    setDistanceKm('');
    setDuration('');
    setCalories('');
    setOpponent('');
    setScore('');
  }

  function submitWeight(event) {
    event.preventDefault();
    const value = Number(weightInput);
    const date = String(weightDate || today).trim();
    if (!Number.isFinite(value) || value <= 0) return;
    onAddWeight({
      id: selectedWeightRecord?.id || undefined,
      date,
      weight: Math.round(value * 100) / 100,
    });
    setWeightInput('');
    setWeightDateOverride('');
  }

  function selectWeightDay(day) {
    setWeightDateOverride(day.dateKey === today ? '' : day.dateKey);
    setWeightInput(day.weightRecord?.weight > 0 ? String(day.weightRecord.weight) : '');
  }

  return (
    <section className="exercise-shell">
      {view === "exercise" && (
      <section className="exercise-stats-row">
        <div className="exercise-stat-card">
          <span>{'📊'}</span>
          <strong>{todayMinutes}</strong>
          <small>{'今日总时长(分钟)'}</small>
        </div>
        <div className="exercise-stat-card">
          <span>{'🔥'}</span>
          <strong>{todayCalories}</strong>
          <small>{'今日消耗(kcal)'}</small>
        </div>
        <div className="exercise-stat-card">
          <span>{'🍪'}</span>
          <strong>{todayCakes}</strong>
          <small>{'获得零食包'}</small>
        </div>
      </section>
      )}

      {view === "weight" && (
      <section className="exercise-card">
        <div className="panel-head">
          <h2>{'体重记录'}</h2>
          <span className="tag">{recordedWeightDays.length} {'天'}</span>
        </div>
        <div className="weight-summary">
          <div>
            <small>{'最新体重(kg)'}</small>
            <strong>{formatWeight(latestWeight?.weight)}</strong>
          </div>
          <div>
            <small>{'本周变化(kg)'}</small>
            <strong>{weekWeightChange == null ? '--' : `${weekWeightChange > 0 ? '+' : ''}${weekWeightChange.toFixed(2)}`}</strong>
          </div>
        </div>
        <form className="weight-form" onSubmit={submitWeight}>
          <label>
            <span>{weightDate === today ? '今日体重(kg)' : `${weightDate} 体重(kg)`}</span>
            <input name="weight" type="number" min="0.01" step="0.01" inputMode="decimal" required value={weightInput} onChange={(event) => {
              const nextValue = event.target.value;
              if (/^\d*(?:\.\d{0,2})?$/.test(nextValue)) setWeightInput(nextValue);
            }} placeholder={'如 65.50'} />
          </label>
          <button type="submit">{'保存修改'}</button>
        </form>
        <WeeklyChart title="近 7 天体重变化" days={days} series={[{ key: "weight", label: "体重" }]} unit="kg" line
          selectedDate={weightDate} onSelect={selectWeightDay} emptyText="近 7 天还没有体重记录，先记录一次；也可以点日期补记。" />
      </section>
      )}

      {view === "exercise" && (
      <>
      <section className={`exercise-card exercise-entry-card ${isTableTennisType(exerciseType) ? 'table-tennis-entry-card' : ''}`}>
        <div className="panel-head">
          <h2>{'记录运动'}</h2>
          <span className="tag">{'每次运动获得一份零食包'} {'🍪'}</span>
        </div>
        <div className="exercise-type-grid" role="group" aria-label="运动类型">
          {exerciseTypes.map((t) => (
            <button className={exerciseType === t.id ? 'active' : ''} type="button" aria-pressed={exerciseType === t.id} key={t.id} onClick={() => selectExerciseType(t.id)}>
              <span><ExerciseIcon src={t.icon} loading="eager" /></span>
              <strong>{t.label}</strong>
            </button>
          ))}
        </div>
        {isTableTennisType(exerciseType) && (
          <div className="table-tennis-entry-head">
            <div>
              <strong>记录一场对局</strong>
              <span>填对手、比分和时长，系统自动归类胜负。</span>
            </div>
            <span className="table-tennis-entry-mark">乒乓球</span>
          </div>
        )}
        <form className="exercise-form" onSubmit={submitExercise}>
          {isTableTennisType(exerciseType) && (
            <label>
              <span>对战日期</span>
              <input name="exerciseDate" type="date" value={exerciseDate} max={today} onChange={(e) => setExerciseDateOverride(e.target.value === today ? '' : e.target.value)} required />
            </label>
          )}
          {(exerciseType === 'running' || exerciseType === 'walking') && (
            <label>
              <span>{`${selectedExerciseType.label}公里`}</span>
              <input name="distanceKm" type="number" min="0.1" step="0.1" inputMode="decimal" value={distanceKm} onChange={(e) => setDistanceKm(e.target.value)} placeholder="如 5.0" required />
            </label>
          )}
          <label>
            <span>{exerciseType === 'badminton' ? '打羽毛球时间(分钟)' : isTableTennisType(exerciseType) ? '乒乓球时间(分钟)' : '运动时长(分钟)'}</span>
            <input name="duration" type="number" min="1" inputMode="numeric" value={duration} onChange={(e) => setDuration(e.target.value)} placeholder="如 30" required />
          </label>
          {exerciseType === 'badminton' ? (
            <div className="exercise-calorie-preview" aria-live="polite">
              <span>自动消耗热量</span>
              <strong>{estimatedCalories || '--'} kcal</strong>
              <small>按 {selectedExerciseType.calPerMin} kcal/分钟估算</small>
            </div>
          ) : isTableTennisType(exerciseType) ? (
            <>
              <label>
                <span>和谁对打</span>
                <input name="opponent" type="text" value={opponent} onChange={(e) => setOpponent(e.target.value)} placeholder="如：小王" required />
              </label>
              <label>
                <span>比分（我方:对方）</span>
                <input name="score" type="text" value={score} onChange={(e) => { e.target.setCustomValidity(''); setScore(e.target.value); }} placeholder="如 3:1" pattern="^\s*\d+\s*[:：-]\s*\d+\s*$" required />
              </label>
              <div className={`table-tennis-score-preview ${liveTableTennisScore ? `is-${liveTableTennisScore.result}` : ''}`} aria-live="polite">
                {liveTableTennisScore ? `本场记为：${exerciseResultLabel(liveTableTennisScore.result)}` : '比分示例：3:1（前者填我方）'}
              </div>
            </>
          ) : (
            <label>
              <span>{'消耗热量(kcal)，可选'}</span>
              <input name="calories" type="number" min="0" inputMode="numeric" value={calories} onChange={(e) => setCalories(e.target.value)} placeholder={estimatedCalories ? `自动估算 ${estimatedCalories}` : '自动估算'} />
            </label>
          )}
          {isTableTennisType(exerciseType) && <small className="exercise-form-hint">输入比分后自动判断胜负，记录会计入今日战绩。</small>}
          <button type="submit">{'记录今日运动'}</button>
        </form>
      </section>

      <section className="exercise-card table-tennis-card">
        <div className="panel-head">
          <div>
            <h2>乒乓球战绩</h2>
            <p className="table-tennis-card-note">每场记一条，自动汇总当天战绩。</p>
          </div>
          <span className="tag">今日 {todayMatchCount} 场</span>
        </div>
        <div className="table-tennis-summary" aria-label="今日乒乓球战绩">
          <div className="table-tennis-scoreline">
            <strong>{todayMatchStats.wins} 胜</strong>
            <span>/</span>
            <strong>{todayMatchStats.losses} 负</strong>
          </div>
          <div className="table-tennis-stat-item"><small>胜率</small><b>{todayDecidedMatches ? `${todayWinRate}%` : '—'}</b></div>
          <div className="table-tennis-stat-item"><small>总时长</small><b>{todayMatchMinutes}<em> 分钟</em></b></div>
        </div>
        <div className="table-tennis-week-head">
          <strong>近 7 天</strong>
          <span>{weekMatchCount} 场 · {weekMatchStats.wins} 胜 {weekMatchStats.losses} 负 · 胜率 {weekDecidedMatches ? `${weekWinRate}%` : '—'}</span>
        </div>
        <WeeklyChart title="近 7 天胜负分布" days={days} unit="场" series={[
          { key: "matchWins", label: "胜", tone: "win" },
          { key: "matchLosses", label: "负", tone: "loss" },
          ...(days.some((day) => day.matchUnknown > 0) ? [{ key: "matchUnknown", label: "未记胜负", tone: "unknown" }] : []),
        ]} />
        <div className="table-tennis-match-list">
          <div className="table-tennis-list-label">近 7 天对局明细</div>
          {weekTableTennisRecords.length === 0 && <p className="empty">近 7 天还没有对战记录，记下第一场吧。</p>}
          {weekTableTennisRecords.map((item) => {
            const result = item.result || parseTableTennisScore(item.score)?.result;
            return (
              <div className={`table-tennis-match-row result-${result || 'unknown'}`} key={item.id}>
                <span className="table-tennis-result-badge">{exerciseResultLabel(result) || '—'}</span>
                <div className="table-tennis-match-main">
                  <strong>{item.opponent ? `对 ${item.opponent}` : '未填写对手'}</strong>
                  <small>{item.date === today ? '今天' : String(item.date || '').slice(5).replace('-', '/')} · {item.score ? `比分 ${item.score}` : '未填写比分'} · {item.duration || 0} 分钟 · {item.time || ''}</small>
                </div>
                <button type="button" onClick={() => onDelete(item.id)}>删除</button>
              </div>
            );
          })}
        </div>
      </section>

      <section className="exercise-card exercise-other-log-card">
        <div className="panel-head">
          <h2>今日其他运动</h2>
          <span className="tag">{todayOtherExerciseRecords.length} 条</span>
        </div>
        <div className="exercise-log-list">
          {todayOtherExerciseRecords.length === 0 && <p className="empty">跑步、散步、健身、羽毛球和瑜伽会显示在这里。</p>}
          {todayOtherExerciseRecords.map((item) => (
            <div className="exercise-log-row" key={item.id}>
              <span className="exercise-log-icon"><ExerciseIcon src={item.icon || exerciseTypeForRecord(item).icon} /></span>
              <div className="exercise-log-info">
                <strong>{exerciseTypeForRecord(item).label}</strong>
                <small>{exerciseRecordMeta(item)}</small>
              </div>
              <button type="button" onClick={() => onDelete(item.id)}>删除</button>
            </div>
          ))}
        </div>
      </section>

      <section className="exercise-card">
        <div className="panel-head">
          <h2>{'最近 7 天趋势'}</h2>
        </div>
        <div className="statistics-metric-tabs" aria-label="运动趋势指标">
          {[{ key: 'minutes', label: '运动时长' }, { key: 'calories', label: '消耗热量' }].map((item) => <button type="button" key={item.key} aria-pressed={trendMetric === item.key} onClick={() => setTrendMetric(item.key)}>{item.label}</button>)}
        </div>
        <WeeklyChart key={trendMetric} title={trendMetric === 'minutes' ? '每日运动时长' : '每日消耗热量'} days={days}
          series={[{ key: trendMetric, label: trendMetric === 'minutes' ? '运动时长' : '消耗热量' }]} unit={trendMetric === 'minutes' ? '分钟' : 'kcal'}
          summary={`近 7 天运动 ${days.filter((day) => day.count > 0).length} 天 · 共 ${days.reduce((sum, day) => sum + day.minutes, 0)} 分钟 · 消耗 ${days.reduce((sum, day) => sum + day.calories, 0)} kcal`} />
      </section>
      </>
      )}
    </section>
  );
}


function daysUntilDate(dateValue) {
  if (!dateValue) return null;
  const target = new Date(dateValue + "T00:00:00");
  if (Number.isNaN(target.getTime())) return null;
  const today = new Date();
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.ceil((target.getTime() - start.getTime()) / 86400000);
}

function LifeListBoard({ goals, onAddGoal, onDeleteGoal, onAddItem, onToggleItem, onDeleteItem, onUpdateItem }) {
  const [expandedCompleted, setExpandedCompleted] = useState({});
  const [editingItem, setEditingItem] = useState(null);

  function toggleCompletedList(goalId) {
    setExpandedCompleted((current) => ({ ...current, [goalId]: !current[goalId] }));
  }

  function startEditingItem(goalId, item) {
    setEditingItem({ goalId, itemId: item.id, title: item.title });
  }

  function saveEditingItem(event) {
    event.preventDefault();
    const title = editingItem?.title.trim();
    if (!title) return;
    onUpdateItem(editingItem.goalId, editingItem.itemId, title);
    setEditingItem(null);
  }

  return (
    <section className="life-list-workspace">
      <details className="panel life-goal-form" open={!goals.length ? true : undefined}>
        <summary>＋ 新增目标<SelectChevron /></summary>
        <form onSubmit={onAddGoal} className="life-goal-form-fields">
          <input name="title" placeholder="例如：一个月减肥5斤" required />
          <label><span>目标日期</span><input name="targetDate" type="date" required /></label>
          <button type="submit">添加目标</button>
        </form>
      </details>
      <div className="life-goal-grid">
        {goals.length === 0 && <section className="panel empty life-empty-state">还没有余生目标，先写下一个想完成的愿望吧。</section>}
        {goals.map((goal) => {
          const items = Array.isArray(goal.items) ? goal.items : [];
          const pendingItems = items.filter((item) => !item.completed);
          const completedItems = items.filter((item) => item.completed);
          const days = daysUntilDate(goal.targetDate);
          const completedCount = completedItems.length;
          return (
            <article className="panel life-goal-card" key={goal.id}>
              <div className="life-goal-card-head">
                <div>
                  <h2>{goal.title}</h2>
                  <p>{goal.targetDate || "未设置日期"}</p>
                </div>
                <button className="icon-button" type="button" onClick={() => onDeleteGoal(goal.id)} aria-label="删除目标">×</button>
              </div>
              <div className={"life-countdown " + (days !== null && days < 0 ? "overdue" : "")}>
                <strong>{days === null ? "--" : days < 0 ? "已超过 " + Math.abs(days) + " 天" : days === 0 ? "就是今天" : days}</strong>
                {days !== null && days >= 0 && <span>天</span>}
              </div>
              <div className="life-progress-line"><span>完成 {completedCount}/{goal.items.length}</span><i><b style={{ transform: `scaleX(${goal.items.length ? completedCount / goal.items.length : 0})` }} /></i></div>
              <div className="life-checkin-list">
                {items.length === 0 && <p className="empty">在这里添加具体的完成打卡项目。</p>}
                {pendingItems.map((item) => (
                  <div className="life-checkin-row" key={item.id}>
                    <button className="life-check-button" type="button" onClick={() => onToggleItem(goal.id, item.id)} aria-label="标记完成"></button>
                    {editingItem?.itemId === item.id && editingItem?.goalId === goal.id ? (
                      <form className="life-edit-form" onSubmit={saveEditingItem}>
                        <input value={editingItem.title} onChange={(event) => setEditingItem((current) => ({ ...current, title: event.target.value }))} autoFocus />
                        <button type="submit">保存</button>
                        <button type="button" onClick={() => setEditingItem(null)}>取消</button>
                      </form>
                    ) : (
                      <span>{item.title}</span>
                    )}
                    <div className="life-row-actions">
                      {editingItem?.itemId !== item.id && <button className="life-edit-button" type="button" onClick={() => startEditingItem(goal.id, item)}>编辑</button>}
                      <button className="life-delete-button" type="button" onClick={() => onDeleteItem(goal.id, item.id)} aria-label="删除打卡项目">×</button>
                    </div>
                  </div>
                ))}
              </div>
              {completedItems.length > 0 && (
                <div className="life-completed-section">
                  <button className="life-completed-toggle" type="button" onClick={() => toggleCompletedList(goal.id)} aria-expanded={Boolean(expandedCompleted[goal.id])}>
                    <span>已完成清单</span><b>{completedItems.length}</b><em>{expandedCompleted[goal.id] ? "收起" : "展开"}</em>
                  </button>
                  {expandedCompleted[goal.id] && (
                    <div className="life-checkin-list life-completed-list">
                      {completedItems.map((item) => (
                        <div className="life-checkin-row completed" key={item.id}>
                          <button className="life-check-button" type="button" onClick={() => onToggleItem(goal.id, item.id)} aria-label="取消完成">✓</button>
                          {editingItem?.itemId === item.id && editingItem?.goalId === goal.id ? (
                            <form className="life-edit-form" onSubmit={saveEditingItem}>
                              <input value={editingItem.title} onChange={(event) => setEditingItem((current) => ({ ...current, title: event.target.value }))} autoFocus />
                              <button type="submit">保存</button>
                              <button type="button" onClick={() => setEditingItem(null)}>取消</button>
                            </form>
                          ) : (
                            <span>{item.title}</span>
                          )}
                          <div className="life-row-actions">
                            {editingItem?.itemId !== item.id && <button className="life-edit-button" type="button" onClick={() => startEditingItem(goal.id, item)}>编辑</button>}
                            <button className="life-delete-button" type="button" onClick={() => onDeleteItem(goal.id, item.id)} aria-label="删除打卡项目">×</button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
              <form className="life-checkin-form" onSubmit={(event) => onAddItem(event, goal.id)}>
                <input name="itemTitle" placeholder="新增打卡项目，例如：每日跑步打卡" required />
                <button type="submit">+</button>
              </form>
            </article>
          );
        })}
      </div>
    </section>
  );
}

export default function Workbench() {
  const [activePage, setActivePage] = useState("today");
  const [arrangementView, setArrangementView] = useState("habits");
  const [dietView, setDietView] = useState("water");
  const [exerciseView, setExerciseView] = useState("weight");
  const bottomNavRef = useRef(null);
  const [clock, setClock] = useState("--:--:--");
  const [plans, setPlans] = useState([]);
  const [lastCompletedPlan, setLastCompletedPlan] = useState(null);
  const [planError, setPlanError] = useState("");
  const [notes, setNotes] = useState([]);
  const [quickNoteStatus, setQuickNoteStatus] = useState("");
  const [quickNoteReady, setQuickNoteReady] = useState(false);
  const quickNoteSaved = quickNoteStatus.startsWith("已保存");
  const [noteEditStatus, setNoteEditStatus] = useState("");
  const [consultations, setConsultations] = useState([]);
  const [watchCheckins, setWatchCheckins] = useState([]);
  const [cinemaTickets, setCinemaTickets] = useState([]);
  const visibleCinemaTickets = useMemo(() => cinemaTickets.filter(ticket => !ticket.deleted), [cinemaTickets]);
  const [ledgerRecords, setLedgerRecords] = useState([]);
  const [ledgerDraft, setLedgerDraft] = useState(null);
  const [ledgerView, setLedgerView] = useState(null);
  const visibleLedger = useMemo(() => ledgerRecords.filter(item => !item.deleted && validLedgerEntry(item))
    .map(item => ({ ...item, category: ledgerCategory(item.type, item.category) })), [ledgerRecords]);
  const [assetItems, setAssetItems] = useState([]);
  const [assetOrder, setAssetOrder] = useState({ ids: [], updatedAt: 0 });
  const [subscriptionRecords, setSubscriptionRecords] = useState([]);
  const [travelRecords, setTravelRecords] = useState([]);
  const [dietRecords, setDietRecords] = useState([]);
  const [exerciseRecords, setExerciseRecords] = useState([]);
  const [weightRecords, setWeightRecords] = useState([]);
  const [quickSaved, setQuickSaved] = useState(null);
  const [anniversaries, setAnniversaries] = useState([]);
  const [lifeGoals, setLifeGoals] = useState([]);
  const [bookShelf, setBookShelf] = useState([]);
  const [waterTarget, setWaterTarget] = useState(defaultWaterTarget);
  const [habits, setHabits] = useState([]);
  const [done, setDone] = useState({});
  const doneDayRef = useRef("");
  const [session, setSession] = useState(null);
  const currentSession = useRef(session);
  currentSession.current = session;
  const [accountState, setAccountState] = useState("checking");
  const [accountUsername, setAccountUsername] = useState("qiye");
  const [syncStatus, setSyncStatus] = useState("正在检查登录状态…");
  const [backupStatus, setBackupStatus] = useState("尚未导出");
  const [editing, setEditing] = useState(null);
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [displayMode, setDisplayMode] = useState("mobile");
  const [androidApp, setAndroidApp] = useState(false);
  const [storageLoaded, setStorageLoaded] = useState(false);
  const widgetDate = useCalendarDay();
  const [nativeConnection, setNativeConnection] = useState(0);
  const [ponyTheme, setPonyTheme] = useState("jade");
  const [tmdbResults, setTmdbResults] = useState([]);
  const [tmdbStatus, setTmdbStatus] = useState("输入剧名搜索，点击结果即可加入观影列表和待看清单");
  const [tmdbSections, setTmdbSections] = useState([]);
  const [animeRecommendationInfo, setAnimeRecommendationInfo] = useState({ loading: true });
  const animeRequestRef = useRef(0);
  const recommendationRequestRef = useRef(0);
  const [tmdbRecommendationStatus, setTmdbRecommendationStatus] = useState("loading");
  const [consultationView, setConsultationView] = useState("today");
  const [marketView, setMarketView] = useState("stocks");
  const [fundSnapshotRevision, setFundSnapshotRevision] = useState(0);
  const [assetSection, setAssetSection] = useState("assets");
  const [assetView, setAssetView] = useState("服役中");
  const [petSupplies, setPetSupplies] = useState(defaultPetSupplies);
  const [petAction, setPetAction] = useState({ type: "idle", text: "等你来陪我玩。" });
  const cloudCollectionSaveRef = useRef({});
  const shellRef = useRef(null);
  const motionView = { plans: arrangementView, diet: dietView, exercise: exerciseView, consultations: consultationView, market: marketView, assets: `${assetSection}:${assetView}` }[activePage] || "";
  useAppMotion(shellRef, `${activePage}:${motionView}`);
  const visibleConsultations = useMemo(() => consultations.filter(item => !item.watchVisibility?.hidden && !item.traktHidden), [consultations]);
  const visibleWatchCheckins = useMemo(() => {
    const hidden = consultations.filter(item => item.watchVisibility?.hidden);
    return watchCheckins.filter(record => !record.traktHidden && !hidden.some(item => String(item.id) === String(record.consultationId) || canMergeConsultations(item, record) && mediaAliasKeys(item).some(key => !key.startsWith("title:") && mediaAliasKeys(record).includes(key))));
  }, [consultations, watchCheckins]);

  function persist(name, value, { localSaved = false } = {}) {
    const nextValue = syncedCollections.includes(name) && Array.isArray(value) ? stampItems(value) : value;
    const cloudSession = session;
    const isWatchCollection = ["consultations", "watchCheckins"].includes(name);
    let localCacheSaved = localSaved || (isWatchCollection && cloudSession
      ? tryWriteStorage(name, nextValue)
      : (writeStorage(name, nextValue), true));
    if (cloudSession) {
      const mergedCollection = isWatchCollection;
      if (mergedCollection) cloudCollectionSaveRef.current[name] = nextValue;
      const saveTask = mergedCollection
        ? saveMergedCloudCollection(cloudSession, name, nextValue)
        : saveCloudItem(cloudSession, name, nextValue);
      saveTask
        .then((savedValue) => {
          if (activeAccountId() !== cloudSession.user.id) return;
          if (mergedCollection && cloudCollectionSaveRef.current[name] !== nextValue) return;
          if (mergedCollection && Array.isArray(savedValue)) savedValue = mergedWatchState({ [name]: savedValue }, { consultations, watchCheckins, ...cloudCollectionSaveRef.current })[name];
          if (name === "consultations" && Array.isArray(savedValue)) {
            setConsultations(savedValue);
            if (!tryWriteStorage("consultations", savedValue)) localCacheSaved = false;
          }
          if (name === "watchCheckins" && Array.isArray(savedValue)) {
            setWatchCheckins(savedValue);
            if (!tryWriteStorage("watchCheckins", savedValue)) localCacheSaved = false;
          }
          setSyncStatus(localCacheSaved
            ? `已同步 · ${nowText()}`
            : `已保存到云端；本机缓存写入失败，重新打开可从云端恢复 · ${nowText()}`);
        })
        .catch((error) => { if (activeAccountId() === cloudSession.user.id) setSyncStatus(`同步失败：${error.message}${localCacheSaved ? "" : "；本机缓存写入失败，当前记录未写入本机"}`); });
    }
  }

  function persistDeletedIds(name, ids) {
    const previous = readDeletedIds(name);
    const next = uniqueIds(ids);
    writeDeletedIds(name, next);
    const cloudSession = session;
    if (cloudSession) {
      saveCloudItem(cloudSession, syncDeletedKey(name), next, previous)
        .then(() => setSyncStatus(`已删除 · ${nowText()}`))
        .catch((error) => setSyncStatus(`同步失败：${error.message}`));
    }
    return next;
  }

  function markDeleted(name, id) {
    return persistDeletedIds(name, [...readDeletedIds(name), id]);
  }

  async function syncFundPortfolioToCloud(nextPortfolio) {
    if (!session) return;
    try {
      const normalized = normalizeFundPortfolio(nextPortfolio);
      const codes = normalized.map((item) => item.code).join(",");
      await Promise.all([
        saveCloudItem(session, "fundPortfolio", normalized),
        saveCloudItem(session, "fundCodes", codes),
      ]);
      setSyncStatus(`基金持仓已同步 · ${nowText()}`);
    } catch (error) {
      setSyncStatus(`基金同步失败：${error.message || "请稍后再试"}`);
    }
  }

  async function syncIndexItemsToCloud(nextItems) {
    if (!session) return;
    try {
      const normalized = normalizeIndexTrackerItems(nextItems);
      await saveCloudItem(session, "indexTrackerItems", normalized);
      setSyncStatus(`指数追踪已同步 · ${nowText()}`);
    } catch (error) {
      setSyncStatus(`指数追踪同步失败：${error.message || "请稍后再试"}`);
    }
  }

  async function syncAssetsToCloud(nextAssets, name = "assets") {
    const normalized = normalizeSavedAssets(nextAssets, name === "assets" ? defaultAssets : "");
    localStorage.setItem(key(name), normalized);
    if (!session) return;
    try {
      await saveCloudItem(session, name, normalized);
      setSyncStatus(`股票名单已同步 · ${nowText()}`);
    } catch (error) {
      setSyncStatus(`股票名单同步失败：${error.message || "请稍后再试"}`);
    }
  }

  function applyCloud(cloud) {
    let localCacheSaved = true;
    const cacheWrite = (write) => {
      try {
        write();
      } catch {
        localCacheSaved = false;
      }
    };
    const writeCached = (name, value) => cacheWrite(() => writeStorage(name, value));
    const deletedTmdbWatchlist = normalizeDeletedTmdbWatchlist(cloud.deletedTmdbWatchlist);
    if (deletedTmdbWatchlist.length) writeCached("deletedTmdbWatchlist", deletedTmdbWatchlist);
    if (Array.isArray(cloud.notes)) {
      setNotes(cloud.notes);
      writeCached("notes", cloud.notes);
    }
    if (Array.isArray(cloud.plans)) {
      setPlans(cloud.plans);
      writeCached("plans", cloud.plans);
    }
    const deletedConsultationIds = new Set((Array.isArray(cloud[syncDeletedKey("consultations")]) ? cloud[syncDeletedKey("consultations")] : []).map((id) => String(id)));
    if (Array.isArray(cloud.consultations)) {
      const nextConsultations = filterDeletedTmdbConsultations(cloud.consultations, deletedTmdbWatchlist).filter((item) => !deletedConsultationIds.has(String(item.id)));
      setConsultations(nextConsultations);
      writeCached("consultations", nextConsultations);
    }
    if (Array.isArray(cloud.dietRecords)) {
      setDietRecords(cloud.dietRecords);
      writeCached("dietRecords", cloud.dietRecords);
    }
    if (Array.isArray(cloud.exerciseRecords)) {
      setExerciseRecords(cloud.exerciseRecords);
      writeCached("exerciseRecords", cloud.exerciseRecords);
    }
    if (Array.isArray(cloud.weightRecords)) {
      setWeightRecords(cloud.weightRecords);
      writeCached("weightRecords", cloud.weightRecords);
    }
    if (Array.isArray(cloud.watchCheckins)) {
      const nextWatchCheckins = dedupeWatchCheckins(cloud.watchCheckins);
      setWatchCheckins(nextWatchCheckins);
      writeCached("watchCheckins", nextWatchCheckins);
    }
    if (Array.isArray(cloud.cinemaTickets)) {
      setCinemaTickets(cloud.cinemaTickets);
      writeCached("cinemaTickets", cloud.cinemaTickets);
    }
    if (Array.isArray(cloud.assetRecords)) {
      setAssetItems(cloud.assetRecords);
      writeCached("assetRecords", cloud.assetRecords);
    }
    if (cloud.assetOrder != null) {
      const nextAssetOrder = normalizeAssetOrder(cloud.assetOrder);
      setAssetOrder(nextAssetOrder);
      writeCached("assetOrder", nextAssetOrder);
    }
    if (Array.isArray(cloud.travelRecords)) {
      setTravelRecords(cloud.travelRecords);
      writeCached("travelRecords", cloud.travelRecords);
    }
    if (Array.isArray(cloud.subscriptionRecords)) {
      setSubscriptionRecords(cloud.subscriptionRecords);
      writeCached("subscriptionRecords", cloud.subscriptionRecords);
    }
    if (Array.isArray(cloud.anniversaries)) {
      const nextAnniversaries = activeAccountId() === "test-workbench"
        ? archive2026HolidayRecords(cloud.anniversaries)
        : withDefaultChineseHolidays(cloud.anniversaries, mergeDeletedIds("anniversaries", cloud));
      setAnniversaries(nextAnniversaries);
      writeCached("anniversaries", nextAnniversaries);
    }
    if (Array.isArray(cloud.lifeGoals)) {
      setLifeGoals(cloud.lifeGoals);
      writeCached("lifeGoals", cloud.lifeGoals);
    }
    if (Array.isArray(cloud.bookShelf)) {
      setBookShelf(cloud.bookShelf);
      writeCached("bookShelf", cloud.bookShelf);
    }
    if (cloud.waterTarget != null && Number.isFinite(Number(cloud.waterTarget))) {
      setWaterTarget(Number(cloud.waterTarget));
      writeCached("waterTarget", Number(cloud.waterTarget));
    }
    if (Array.isArray(cloud.habits || cloud.checkins)) {
      const nextHabits = cloud.habits || cloud.checkins;
      setHabits(nextHabits);
      writeCached("habits", nextHabits);
    }
    if (Array.isArray(cloud.deletedHabitIds)) {
      writeCached("deletedHabitIds", cloud.deletedHabitIds);
    }
    syncedCollections.forEach((name) => {
      const deletedIds = cloud[syncDeletedKey(name)];
      if (Array.isArray(deletedIds)) cacheWrite(() => writeDeletedIds(name, deletedIds));
    });
    if (cloud[`done:${todayKey()}`]) {
      setDone(cloud[`done:${todayKey()}`]);
      writeCached(`done:${todayKey()}`, cloud[`done:${todayKey()}`]);
    }
    if (cloud.petSupplies && typeof cloud.petSupplies === "object") {
      const nextPetSupplies = normalizePetSupplies(cloud.petSupplies);
      setPetSupplies(nextPetSupplies);
      writeCached("petSupplies", nextPetSupplies);
    }
    if (cloud.petSuppliesUpdatedAt != null) {
      writeCached("petSuppliesUpdatedAt", Number(cloud.petSuppliesUpdatedAt) || 0);
    }
    if (cloud.petRewardHistory && typeof cloud.petRewardHistory === "object") {
      writeCached("petRewardHistory", cloud.petRewardHistory);
    }
    if (typeof cloud.assets === "string") {
      const nextAssets = normalizeSavedAssets(cloud.assets);
      cacheWrite(() => {
        localStorage.setItem(key("assets"), nextAssets);
        localStorage.removeItem(key("marketCache"));
      });
    }
    if (typeof cloud.watchAssets === "string") {
      cacheWrite(() => {
        localStorage.setItem(key("watchAssets"), normalizeSavedAssets(cloud.watchAssets, ""));
        localStorage.removeItem(key("watchMarketCache"));
      });
    }
    if (typeof cloud.assets === "string" || typeof cloud.watchAssets === "string") window.dispatchEvent(new Event("stock-lists-changed"));
    if (Array.isArray(cloud.fundPortfolio)) {
      const nextFundPortfolio = normalizeFundPortfolio(cloud.fundPortfolio);
      writeCached("fundPortfolio", nextFundPortfolio);
      const nextFundCodes = cloud.fundCodes || nextFundPortfolio.map((item) => item.code).join(",");
      if (nextFundCodes) {
        cacheWrite(() => localStorage.setItem(key("fundCodes"), nextFundCodes));
      } else {
        cacheWrite(() => localStorage.removeItem(key("fundCodes")));
      }
      cacheWrite(() => localStorage.removeItem(key("fundCache")));
      setFundSnapshotRevision(value => value + 1);
    }
    if (Array.isArray(cloud.indexTrackerItems)) {
      writeCached("indexTrackerItems", normalizeIndexTrackerItems(cloud.indexTrackerItems));
      cacheWrite(() => localStorage.removeItem(key("indexTrackerCache")));
    }
    return localCacheSaved;
  }

  async function syncFromCloud(nextSession = session) {
    return syncAll(nextSession);
  }

  async function syncAll(nextSession = session) {
    if (!nextSession) return;
    setSyncStatus("正在同步（合并云端与本机）...");
    try {
      const cloud = await loadCloudItems(nextSession, { fresh: true });
      if (activeAccountId() !== nextSession.user.id) return;
      const localCacheSaved = applyCloud(mergeCloudWithLocal(cloud));
      const ordinary = await saveOrdinaryCloudChanges(nextSession);
      if (activeAccountId() !== nextSession.user.id) return;
      const ordinaryCacheSaved = applyCloud(mergeCloudWithLocal(ordinary.items));
      const watch = await saveWatchCloudState(nextSession);
      if (activeAccountId() !== nextSession.user.id) return;
      const watchCacheSaved = applyCloud(mergedWatchState(watch.items));
      setSyncStatus(localCacheSaved && ordinaryCacheSaved && watchCacheSaved
        ? `同步完成 · ${nowText()}`
        : `云端同步完成；部分本机缓存写入失败，重新打开可从云端恢复 · ${nowText()}`);
    } catch (error) {
      if (activeAccountId() === nextSession.user.id) setSyncStatus(`同步失败：${error.message || "请稍后再试"}`);
    }
  }

  async function refreshWatchCheckinsFromCloud() {
    const cloudSession = session;
    if (!cloudSession) {
      setSyncStatus("请先登录账号后再刷新云端");
      return false;
    }
    setSyncStatus("正在刷新观影记录...");
    try {
      const saved = await saveWatchCloudState(cloudSession);
      if (activeAccountId() !== cloudSession.user.id) return false;
      const merged = mergedWatchState(saved.items);
      const nextWatchCheckins = merged.watchCheckins;
      const nextConsultations = syncConsultationStatusFromWatchCheckins(merged.consultations, nextWatchCheckins);
      setConsultations(nextConsultations);
      const consultationCacheSaved = tryWriteStorage("consultations", nextConsultations);
      setWatchCheckins(nextWatchCheckins);
      const watchCacheSaved = tryWriteStorage("watchCheckins", nextWatchCheckins);
      setSyncStatus(`观影记录已刷新 · 看过 ${countUniqueWatchItems(nextConsultations, (item) => item.status === "看过的剧")} · 记录 ${nextWatchCheckins.length}${consultationCacheSaved && watchCacheSaved ? "" : " · 本机缓存写入失败，重新打开可从云端恢复"} · ${nowText()}`);
      return true;
    } catch (error) {
      setSyncStatus(`观影记录刷新失败：${error.message || "请稍后再试"}`);
      return false;
    }
  }

  useEffect(() => {
    const accountController = new AbortController();
    try {
      localStorage.removeItem(key("novelDocuments"));
      localStorage.removeItem(key("deletedIds:novelDocuments"));
    } catch {}
    migrateLegacyData();
    const savedPage = localStorage.getItem(key("activePage"));
    const resumeRecorder = savedPage === "record" && (window.QiyeNative || navigator.userAgent.includes("QiyeAndroid/"));
    const nextPage = resumeRecorder || pages.some((page) => page.id === savedPage) ? savedPage : "today";
    setActivePage(nextPage);
    setPlans(readStorage("plans", []));
    setNotes(readStorage("notes", []));
    const savedWatchCheckins = dedupeWatchCheckins(readStorage("watchCheckins", []));
    const nextConsultations = syncConsultationStatusFromWatchCheckins(
      filterDeletedTmdbConsultations(readStorage("consultations", []), readStorage("deletedTmdbWatchlist", [])),
      savedWatchCheckins,
    );
    setConsultations(nextConsultations);
    tryWriteStorage("consultations", nextConsultations);
    setDietRecords(readStorage("dietRecords", []));
    setExerciseRecords(readStorage("exerciseRecords", []));
    setWeightRecords(readStorage("weightRecords", []));
    setWatchCheckins(savedWatchCheckins);
    tryWriteStorage("watchCheckins", savedWatchCheckins);
    setCinemaTickets(readStorage("cinemaTickets", []));
    setLedgerRecords(readStorage("ledgerRecords", []));
    setAssetItems(readAssetRecords());
    setAssetOrder(normalizeAssetOrder(readStorage("assetOrder", null)));
    setSubscriptionRecords(readStorage("subscriptionRecords", []));
    setTravelRecords(readStorage("travelRecords", []));
    const savedAnniversaries = readStorage("anniversaries", []);
    const nextAnniversaries = activeAccountId() === "test-workbench"
      ? archive2026HolidayRecords(savedAnniversaries)
      : withDefaultChineseHolidays(savedAnniversaries, readDeletedIds("anniversaries"));
    if (nextAnniversaries !== savedAnniversaries) tryWriteStorage("anniversaries", nextAnniversaries);
    setAnniversaries(nextAnniversaries);
    setLifeGoals(readStorage("lifeGoals", []));
    setBookShelf(readStorage("bookShelf", []));
    setWaterTarget(readStorage("waterTarget", defaultWaterTarget));
    setHabits(readStorage("habits", readStorage("checkins", [])));
    const bootDate = todayKey();
    const savedDone = readStorage(`done:${bootDate}`, {});
    doneDayRef.current = bootDate;
    setDone(savedDone);
    setPetSupplies({ ...defaultPetSupplies, ...readStorage("petSupplies", defaultPetSupplies) });
    setStorageLoaded(true);
    const applyResponsiveMode = () => {
      const isAndroidApp = Boolean(window.QiyeNative) || /QiyeAndroid\//.test(navigator.userAgent);
      setAndroidApp(isAndroidApp);
      const nextMode = !isAndroidApp && window.innerWidth >= 960 ? "desktop" : "mobile";
      setDisplayMode(nextMode);
      try { localStorage.setItem(key("displayMode"), nextMode); } catch {}
      return nextMode;
    };
    applyResponsiveMode();
    if (nextPage === "consultations") setConsultationView("today");
    window.addEventListener("resize", applyResponsiveMode);
    const nativeReady = () => { applyResponsiveMode(); setNativeConnection(value => value + 1); };
    window.addEventListener("qiye-native-ready", nativeReady);
    const accountChanged = event => {
      if (event.key === activeAccountStorageKey) window.location.reload();
      if (event.key === key("ledgerRecords")) setLedgerRecords(readStorage("ledgerRecords", []));
    };
    window.addEventListener("storage", accountChanged);
    setPonyTheme(ponyThemes.some((theme) => theme.id === localStorage.getItem(key("ponyTheme"))) ? localStorage.getItem(key("ponyTheme")) : "jade");
    setClock(clockText());
    let lastMinute = clockText().slice(0, 5);
    const timer = setInterval(() => {
      const nextClock = clockText();
      if (nextClock.slice(0, 5) === lastMinute) return;
      lastMinute = nextClock.slice(0, 5);
      setClock(nextClock);
    }, 1000);

    restoreAccount(accountController.signal);

    return () => {
      accountController.abort();
      clearInterval(timer);
      window.removeEventListener("resize", applyResponsiveMode);
      window.removeEventListener("qiye-native-ready", nativeReady);
      window.removeEventListener("storage", accountChanged);
    };
  }, []);

  useEffect(() => {
    if (!storageLoaded || activePage !== "consultations" || !["tv", "movies", "variety"].includes(consultationView) || recommendationRequestRef.current) return;
    loadTmdbRecommendations();
  }, [activePage, consultationView, storageLoaded]);

  useLayoutEffect(() => {
    if (!storageLoaded || doneDayRef.current === widgetDate) return;
    const next = readStorage(`done:${widgetDate}`, {});
    doneDayRef.current = widgetDate;
    setDone(next);
  }, [storageLoaded, widgetDate]);

  useEffect(() => {
    if (!storageLoaded || (activePage !== "consultations" && !androidApp)) return;
    if (!consultations.some((item) => item.tmdbId && (item.tmdbMediaType || "tv") !== "movie")) return;

    const refreshKey = key("tmdbTrackedRefreshDate:v2");
    if (localStorage.getItem(refreshKey) === todayKey()) return;
    try { localStorage.setItem(refreshKey, todayKey()); } catch {}
    refreshTmdbTrackedItems({ automatic: true });
  }, [activePage, consultations.length, androidApp, storageLoaded, widgetDate]);

  const stats = useMemo(() => {
    const finishedHabits = habits.filter((item) => done[item.id]).length;
    const todayPlans = plans.filter((plan) => plan.date === widgetDate);
    const finishedPlans = todayPlans.filter((plan) => plan.status === "已完成").length;
    const todayDiet = dietRecords.filter((item) => item.date === widgetDate);
    return {
      checkin: `${finishedHabits}/${habits.length}`,
      plans: `${finishedPlans}/${todayPlans.length}`,
      pendingTasks: plans.filter((plan) => plan.status !== "已完成").length,
      todayPending: todayPlans.filter((plan) => plan.status !== "已完成").length,
      notes: `${notes.length} 条`,
      dietToday: todayDiet.length,
      consultations: visibleConsultations.filter((item) => item.status !== "已归档").length,
    };
  }, [visibleConsultations, dietRecords, done, habits, notes, plans, widgetDate]);

  const showRecent = activePage === "today" || (activePage === "consultations" && consultationView === "recent");
  const recentWatched = useMemo(() => (
    showRecent
      ? recentWatchedMedia(visibleWatchCheckins, visibleConsultations, widgetDate)
      : []
  ), [showRecent, visibleWatchCheckins, visibleConsultations, widgetDate]);
  const pendingTodayPlans = plans.filter((plan) => plan.date === widgetDate && plan.status !== "已完成");
  const todayPlans = pendingTodayPlans.slice(0, 3);
  const completedPlan = lastCompletedPlan && plans.find((plan) => plan.id === lastCompletedPlan.id && plan.date === widgetDate && plan.status === "已完成");

  useEffect(() => {
    if (activePage !== "today") {
      setLastCompletedPlan(null);
      setQuickNoteReady(false);
      setQuickNoteStatus("");
    }
    setPlanError("");
    bottomNavRef.current?.querySelector('[aria-current="page"]')?.scrollIntoView({
      inline: "center",
      block: "nearest",
      behavior: "auto",
    });
  }, [activePage, displayMode]);

  function switchPage(page, watchView = "today") {
    if (page !== "ledger") { setLedgerDraft(null); setLedgerView(null); }
    setActivePage(page);
    if (page === "consultations") setConsultationView(watchView);
    try { localStorage.setItem(key("activePage"), page); } catch {}
    setMenuOpen(false);
    document.querySelector(".work-area")?.scrollTo({ top: 0 });
    document.querySelector(".content")?.scrollTo({ top: 0 });
  }

  useEffect(() => {
    if (!storageLoaded || accountState === "checking" || !androidApp || !window.QiyeNative?.syncReminders) return;
    let current = true;
    const reminders = window.QiyeNative.configureNotifications
      ? nativeReminderSchedule({ plans, consultations: visibleConsultations, anniversaries, subscriptionRecords,
        ...(nativeSupportsHabitReminders(window.QiyeNative.version) ? { habits, done } : {}) })
      : nativeReminderTasks(plans);
    window.QiyeNative.syncReminders(reminders, session?.user.id || activeAccountId()).then(state => {
      if (current) window.dispatchEvent(new CustomEvent("qiye-notification-state", { detail: state }));
    }).catch(error => {
      if (current) window.dispatchEvent(new CustomEvent("qiye-notification-error", { detail: error.message }));
    });
    return () => { current = false; };
  }, [androidApp, storageLoaded, nativeConnection, plans, visibleConsultations, anniversaries, subscriptionRecords, habits, done, accountState, session, widgetDate]);

  useEffect(() => {
    if (!storageLoaded || accountState === "checking" || !androidApp || !window.QiyeNative?.syncFundProfit) return;
    let current = true;
    const snapshot = fundNotificationSnapshot(readStorage("fundPortfolio", []));
    window.QiyeNative.syncFundProfit(snapshot, session?.user.id || activeAccountId()).then(state => {
      if (current) window.dispatchEvent(new CustomEvent("qiye-notification-state", { detail: state }));
    }).catch(error => {
      if (current) window.dispatchEvent(new CustomEvent("qiye-notification-error", { detail: error.message }));
    });
    return () => { current = false; };
  }, [androidApp, storageLoaded, nativeConnection, accountState, session, fundSnapshotRevision]);

  useEffect(() => {
    if (!storageLoaded || accountState === "checking" || !androidApp || !window.QiyeNative?.syncWidgets) return;
    window.QiyeNative.syncWidgets({ ...widgetSnapshot(plans, dietRecords, waterTarget, widgetDate, visibleConsultations, assetItems, assetIconImageMap, anniversaries, visibleLedger), theme: ponyTheme, owner: session?.user.id || activeAccountId() });
  }, [androidApp, storageLoaded, nativeConnection, plans, dietRecords, waterTarget, widgetDate, visibleConsultations, assetItems, anniversaries, visibleLedger, accountState, session, ponyTheme]);

  useEffect(() => {
    if (!androidApp || !storageLoaded) return;
    const open = (page) => {
      const month = /^ledger-(\d{4}-(?:0[1-9]|1[0-2]))$/.exec(page)?.[1];
      if (month || page === "ledger" || page === "ledger-year" || page === "ledger-new") {
        switchPage("ledger");
        if (page !== "ledger-new") setLedgerView({ yearly: page === "ledger-year", month });
        if (page === "ledger-new") setLedgerDraft(draft => draft || {});
        delete window.__qiyeWidgetPending;
        return;
      }
      if (!["plans", "diet", "consultations", "assets", "anniversaries", "subscriptions", "habits", "funds"].includes(page)) return;
      if (page === "funds") { setMarketView("funds"); switchPage("market"); }
      else switchPage(page === "anniversaries" || page === "habits" ? "plans" : page === "subscriptions" ? "assets" : page);
      if (page === "anniversaries") setArrangementView("anniversaries");
      else if (page === "subscriptions") setAssetSection("subscriptions");
      else if (page === "plans") setArrangementView("tasks");
      else if (page === "habits") setArrangementView("habits");
      else if (page === "diet") setDietView("water");
      else if (page === "consultations") setConsultationView("today");
      else { setAssetSection("assets"); setAssetView("服役中"); }
      delete window.__qiyeWidgetPending;
    };
    window.__qiyeOpenWidget = open;
    if (window.__qiyeWidgetPending) open(window.__qiyeWidgetPending);
    return () => { if (window.__qiyeOpenWidget === open) delete window.__qiyeOpenWidget; };
  }, [androidApp, storageLoaded]);

  useEffect(() => {
    if (!androidApp) return;
    const open = () => { switchPage("plans"); setArrangementView("tasks"); delete window.__qiyeTasksPending; };
    window.__qiyeOpenTasks = open;
    if (window.__qiyeTasksPending) open();
    return () => { if (window.__qiyeOpenTasks === open) delete window.__qiyeOpenTasks; };
  }, [androidApp]);

  useEffect(() => {
    if (!androidApp) return;
    const back = () => {
      if (!window.dispatchEvent(new Event("qiye-reader-back", { cancelable: true }))) return true;
      if (!window.dispatchEvent(new Event("qiye-modal-back", { cancelable: true }))) return true;
      if (menuOpen) { setMenuOpen(false); return true; }
      if (overviewOpen) { setOverviewOpen(false); return true; }
      if (editing) { cancelEditing(); return true; }
      if (activePage !== "today") { switchPage("today"); return true; }
      return false;
    };
    window.__qiyeHandleBack = back;
    return () => { if (window.__qiyeHandleBack === back) delete window.__qiyeHandleBack; };
  }, [androidApp, menuOpen, overviewOpen, editing, activePage]);

  function toggleDisplayMode() {
    const next = displayMode === "desktop" ? "mobile" : "desktop";
    setDisplayMode(next);
    localStorage.setItem(key("displayMode"), next);
  }

  function changePonyTheme(theme) {
    setPonyTheme(theme);
    localStorage.setItem(key("ponyTheme"), theme);
  }

  function changePetSupply(type, amount, actionText, actionType = type, happinessDelta = 0) {
    setPetSupplies((current) => {
      if (amount < 0 && happinessDelta > 0 && Number(current[type] || 0) < -amount) return current;
      const updatedAt = Date.now();
      const next = {
        ...defaultPetSupplies,
        ...current,
        [type]: Math.max(0, Number(current[type] || 0) + amount),
        happiness: Math.max(0, Number(current.happiness || 0) + happinessDelta),
      };
      writeStorage("petSupplies", next);
      writeStorage("petSuppliesUpdatedAt", updatedAt);
      persist("petSupplies", next);
      persist("petSuppliesUpdatedAt", updatedAt);
      return next;
    });
    setPetAction({ type: actionType, text: happinessDelta > 0 ? `${actionText} 幸福值 +${happinessDelta}。` : actionText, startedAt: Date.now() });
  }

  function rewardPetOnce(rewardId, type, amount, actionText) {
    const history = readStorage("petRewardHistory", {});
    if (history[rewardId]) return;
    const nextHistory = { ...history, [rewardId]: nowText() };
    writeStorage("petRewardHistory", nextHistory);
    persist("petRewardHistory", nextHistory);
    changePetSupply(type, amount, actionText, "reward");
  }

  function usePetSupply(type) {
    const item = petSupplyItems.find((entry) => entry.id === type);
    if (!item) return;
    if (!petSupplies[type]) {
      setPetAction({ type: "idle", text: `${item.label}还没有库存，先完成对应日常吧。` });
      return;
    }
    changePetSupply(type, -1, item.action, type, 1);
  }

  function rewardWatchedMovie(id) {
    if (readStorage("petRewardHistory", {})[`watch:${id}`]) return;
    rewardPetOnce(`watch-checkin:${id}:movie`, "stick", 1, "看完一部电影，招呼互动 +1。");
  }

  async function loadTmdbRecommendations({ refreshAnime = false, animeOnly = false } = {}) {
    if (animeOnly) {
      const animeRequestId = ++animeRequestRef.current;
      const currentAnimeRequest = () => animeRequestRef.current === animeRequestId;
      setAnimeRecommendationInfo((current) => ({ ...current, loading: true, error: "" }));
      try {
        const response = await fetch(`/api/anime-updates${refreshAnime ? "?refresh=1" : ""}`, { cache: "no-store", signal: AbortSignal.timeout(30000) });
        const data = await response.json();
        if (!response.ok || !data.ok) throw new Error(data.error || "动漫推荐加载失败");
        if (!currentAnimeRequest()) return;
        setTmdbSections((current) => mergeRecommendationSources(current.filter((section) => !section.id.startsWith("anime")), null, data));
        setAnimeRecommendationInfo({ loading: false, generatedAt: data.generatedAt, stale: data.stale, warnings: data.warnings || [], metadataNote: data.metadataNote });
      } catch (error) {
        if (currentAnimeRequest()) setAnimeRecommendationInfo((current) => ({ ...current, loading: false, error: "动漫推荐更新失败，请点刷新片单重试", stale: Boolean(current.generatedAt) }));
      }
      return;
    }
    const requestId = ++recommendationRequestRef.current;
    const currentRequest = () => recommendationRequestRef.current === requestId;
    setTmdbRecommendationStatus("loading");
    try {
      const response = await fetch("/api/tmdb/recommendations", { signal: AbortSignal.timeout(30000) });
      const text = await response.text();
      const data = text ? JSON.parse(text) : {};
      const sections = response.ok && data.ok === true && Array.isArray(data.sections) ? data.sections : [];
      if (!sections.length) throw new Error(data.error || "TMDB 没有返回真实影视数据");
      if (!currentRequest()) return;
      setTmdbSections((current) => mergeRecommendationSources(sections, null, { sections: current.filter((section) => section.id.startsWith("anime")) }));
      setTmdbRecommendationStatus("");
      try {
        const mediaResponse = await fetch("/api/media-updates?days=7&compact=1", { signal: AbortSignal.timeout(15000) });
        const mediaData = await mediaResponse.json();
        if (currentRequest() && mediaResponse.ok && mediaData.ok) {
          setTmdbSections((current) => mergeRecommendationSources(current, mediaData, null));
        }
      } catch { /* 已有片单仍可浏览。 */ }
    } catch (error) {
      if (currentRequest()) setTmdbRecommendationStatus("片单更新失败，请点刷新片单重试。");
    }
  }

  function syncDeletedTmdbWatchlistToCloud() {
    const cloudSession = session;
    if (!cloudSession) return;
    saveCloudItem(cloudSession, "deletedTmdbWatchlist", normalizeDeletedTmdbWatchlist(readStorage("deletedTmdbWatchlist", [])))
      .then(() => setSyncStatus(`已同步删除记录 · ${nowText()}`))
      .catch((error) => setSyncStatus(`同步失败：${error.message}`));
  }

  async function searchTmdb(query) {
    const keyword = query.trim();
    if (!keyword) return;
    setTmdbStatus("正在搜索 TMDB...");
    try {
      const results = await fetchTmdbResults(keyword);
      setTmdbResults(results);
      setTmdbStatus(`找到 ${results.length} 条结果，点击卡片即可加入观影列表和待看清单`);
    } catch (error) {
      setTmdbStatus(`TMDB 搜索暂时失败：${error.message || "请稍后重试"}`);
    }
  }

  async function importTmdb(item) {
    setTmdbStatus(`正在读取《${item.titleZh || item.title}》的详情...`);
    let details = {};
    let omdbDetails = {};
    let watchlistStatus = item.bangumiId && !item.tmdbId ? " · 尚未匹配 TMDB，已保留 Bangumi 资料" : "";
    const mediaType = tmdbMediaType(item);
    if (item.tmdbId) {
      try {
        const response = await fetch(`/api/tmdb/details?id=${encodeURIComponent(item.tmdbId)}&type=${encodeURIComponent(mediaType)}`);
        const text = await response.text();
        const data = text ? JSON.parse(text) : {};
        if (!response.ok) throw new Error(data.error || "详情读取失败");
        details = data;
      } catch (error) {
        setTmdbStatus(`详情读取失败，已按搜索结果加入：${error.message || "请稍后重试"}`);
      }
    }
    if (mediaType === "movie" || mediaType === "tv") {
      try {
        const response = await fetch(`/api/omdb/details?title=${encodeURIComponent(item.title || item.titleZh || "")}&type=${encodeURIComponent(mediaType === "movie" ? "movie" : "series")}`);
        const text = await response.text();
        const data = text ? JSON.parse(text) : {};
        if (response.ok && !data.error) {
          omdbDetails = data;
        }
      } catch {
        // ignore OMDb fallback errors
      }
    }
    if (item.tmdbId) {
      clearDeletedTmdbId(item);
      syncDeletedTmdbWatchlistToCloud();
      try {
        const response = await fetch("/api/tmdb/watchlist", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mediaId: item.tmdbId, mediaType }),
        });
        const text = await response.text();
        const data = text ? JSON.parse(text) : {};
        if (!response.ok) throw new Error(data.error || "写入 TMDB 片单失败");
        watchlistStatus = " · 已同步 TMDB 片单";
      } catch (error) {
        watchlistStatus = ` · TMDB 片单未同步：${error.message || "请稍后重试"}`;
      }
      try {
        const response = await fetch("/api/trakt/watchlist", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mediaId: item.tmdbId, mediaType }),
        });
        const text = await response.text();
        const data = text ? JSON.parse(text) : {};
        if (!response.ok) throw Object.assign(new Error(data.error || "写入待看清单失败"), { code: data.code });
        watchlistStatus += data.alreadyAdded ? " · 待看已有" : " · 已加入待看清单";
      } catch (error) {
        watchlistStatus += error.code === "not_connected"
          ? " · 待看未添加（未连接）"
          : error.code === "needs_authorization"
            ? " · 待看需要重新授权"
            : ` · 待看未同步：${error.message || "请稍后重试"}`;
      }
    }
    const mergedItem = {
      ...item,
      title: item.titleZh || item.title,
      posterUrl: item.posterUrl || "",
      imdbRating: omdbDetails.imdbRating || item.imdbRating || "",
      imdbVotes: omdbDetails.imdbVotes || item.imdbVotes || "",
      imdbID: omdbDetails.imdbId || item.imdbID || "",
      ...details,
    };
    const inferredCategory = inferMediaCategory(mergedItem);
    const nextItem = {
      id: crypto.randomUUID(),
      ...mergedItem,
      category: inferredCategory,
      type: { movie: "电影", tv: "电视剧", variety: "综艺", anime: "动漫" }[inferredCategory] || mergedItem.type || "电视剧",
      status: "想看的剧",
      watchVisibility: { hidden: false, updatedAt: Date.now() },
      rating: "",
      watchedDate: "",
      season: mergedItem.season || "1",
      currentEpisode: mergedItem.currentEpisode || "",
      updateEpisodes: mergedItem.updateEpisodes || "",
      totalEpisodes: mergedItem.totalEpisodes || "",
      time: nowText(),
    };
    const next = dedupeConsultations([nextItem, ...consultations]);
    setConsultations(next);
    persist("consultations", next);
    setTmdbStatus(`已加入：${mergedItem.title || item.title}${nextItem.nextAirDate ? ` · 下次 ${nextItem.nextAirDate} 更新第 ${nextItem.updateEpisodes || "--"} 集` : ""}${watchlistStatus}`);
    return nextItem;
  }

  async function syncTmdbRating({ id, rating }) {
    const item = consultations.find((record) => record.id === id);
    const value = Math.round(Number(rating) * 2) / 2;
    if (!item?.tmdbId || !Number.isFinite(value) || value < 0.5 || value > 10) return false;
    try {
      const response = await fetch("/api/tmdb/rating", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mediaId: item.tmdbId, mediaType: tmdbMediaType(item), rating: value }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "TMDB 评分同步失败");
      return true;
    } catch (error) {
      setTmdbStatus(error.message || "TMDB 评分同步失败");
      return false;
    }
  }

  function isCompletedConsultation(item) {
    return item?.status === "\u770b\u8fc7\u7684\u5267" || item?.status === "\u5df2\u5f52\u6863";
  }

  async function resolveTmdbConsultation(item) {
    if (item?.tmdbId) return item;
    const title = String(item?.titleZh || item?.title || item?.originalTitle || "").trim();
    if (!title) return item;
    const response = await fetch(`/api/tmdb/search?query=${encodeURIComponent(title)}`);
    const text = await response.text();
    const data = text ? JSON.parse(text) : {};
    if (!response.ok) throw new Error(data.error || "TMDB 搜索失败");
    return findExactTmdbMatch(item, data.results) || item;
  }

  async function exportTraktToTmdb({ signal, onProgress } = {}) {
    const account = currentSession.current;
    let exported = 0;
    let requestRetries = 0;
    let timeoutRetries = 0;
    let busyRetries = 0;
    let busyWaitedMs = 0;
    const report = message => onProgress?.(`TMDB 已确认 ${exported} 项，${message}`);
    const unconfirmed = (code, message) => ({ ok: false, exported, failed: 0, pending: null, errors: [{ code, message }] });
    while (true) {
      signal?.throwIfAborted();
      if (!account || account.user.id !== "personal-workbench" || currentSession.current !== account || activeAccountId() !== account.user.id) throw new Error("登录状态已改变，请回到主账号重新同步");
      let response, result;
      try {
        response = await fetch("/api/tmdb/trakt-export", {
          method: "POST", signal: AbortSignal.any([AbortSignal.timeout(30000), ...(signal ? [signal] : [])]),
          headers: { "Content-Type": "application/json", "X-Workbench-Account": account.user.id },
          body: "{}",
        });
        result = await response.json();
      } catch {
        result = null;
      }
      signal?.throwIfAborted();
      if (currentSession.current !== account || activeAccountId() !== account.user.id) throw new Error("账号已切换，本次同步已停止");
      if (response?.status === 409) {
        const busyError = Array.isArray(result?.errors) && result.errors.find(error => error?.code === "export_busy");
        const retryAfter = Number(busyError?.retryAfter);
        const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(61000, Math.ceil(retryAfter) * 1000)
          : 3000;
        if (busyRetries >= 3 || busyWaitedMs + waitMs > 125000) {
          return unconfirmed("export_busy", "TMDB 仍在处理上一批，请稍后点击“增量更新”继续。");
        }
        busyRetries++;
        busyWaitedMs += waitMs;
        report(`上一批仍在处理，${waitMs / 1000} 秒后继续。`);
        await waitForTraktRetry(waitMs, signal);
        continue;
      }
      const validReceipt = typeof result?.ok === "boolean" && Array.isArray(result.errors)
        && [result.exported, result.failed, result.pending].every(value => Number.isSafeInteger(value) && value >= 0)
        && result.exported + result.failed <= 20 && result.failed <= result.errors.length
        && (result.ok ? result.errors.length === 0 : result.pending > 0 || result.errors.length > 0);
      if (!response?.ok || !validReceipt) {
        const temporary = !response || response.ok || [408, 429, 500, 502, 503, 504].includes(response.status);
        const retryAfter = Number(response?.headers?.get("Retry-After")) || 0;
        if (temporary && requestRetries < 2 && retryAfter <= 60) {
          const seconds = Math.max(2 ** (requestRetries + 1), Math.ceil(retryAfter));
          requestRetries++;
          report(`本批次未确认，${seconds} 秒后重试（${requestRetries}/2）。`);
          await waitForTraktRetry(seconds * 1000, signal);
          continue;
        }
        return unconfirmed("export_unconfirmed", result?.error || "TMDB 本批次未确认，请稍后点击“增量更新”继续。");
      }
      requestRetries = 0;
      exported += result.exported;
      if (result.exported > 0 && result.errors.some(error => error?.code === "export_timeout") && timeoutRetries < 2) {
        timeoutRetries++;
        report("本批次超时，正在继续更新…");
        continue;
      }
      if (!result.pending || !result.exported || result.failed || result.errors.length) {
        return { ...result, ok: result.ok && result.pending === 0, exported };
      }
      report(`剩余 ${result.pending} 项，正在继续更新…`);
    }
  }

  async function syncTmdbWatchlist() {
    setTmdbStatus("正在读取 TMDB 待看片单…");
    try {
      const account = activeAccountId();
      const response = await fetch("/api/tmdb/watchlist");
      const text = await response.text();
      const data = text ? JSON.parse(text) : {};
      if (!response.ok) throw new Error(data.error || "TMDB 片单同步失败");
      if (activeAccountId() !== account) return;
      const incoming = Array.isArray(data.items) ? data.items : [];
      const isDeleted = isDeletedTmdbItem;
      const keptIncoming = incoming.filter((item) => !isDeleted(item));
      const incomingByKey = new Map(keptIncoming.map((item) => [consultationKey(item), item]));
      const current = mergedWatchState(cloudCollectionSaveRef.current, { consultations, watchCheckins });
      const refreshedItems = current.consultations.map((item) => {
        const fresh = incomingByKey.get(consultationKey(item));
        return fresh ? mergeTmdbFields(item, fresh) : item;
      });
      const refreshedKeys = new Set(refreshedItems.map(consultationKey));
      const nextItems = keptIncoming
        .filter((item) => !refreshedKeys.has(consultationKey(item)))
        .map((item) => ({
          id: crypto.randomUUID(),
          ...item,
          status: "想看的剧",
          rating: "",
          watchedDate: "",
          season: item.season || "1",
          currentEpisode: item.currentEpisode || "",
          updateEpisodes: item.updateEpisodes || "",
          totalEpisodes: item.totalEpisodes || "",
          time: nowText(),
        }));
      const refreshedCount = keptIncoming.length - nextItems.length;
      const next = syncConsultationStatusFromWatchCheckins(dedupeConsultations([...nextItems, ...refreshedItems]), current.watchCheckins);
      setConsultations(next);
      persist("consultations", next);
      setTmdbStatus(`TMDB 资料已刷新：更新 ${refreshedCount} 部、新增待看 ${nextItems.length} 部`);
    } catch (error) {
      setTmdbStatus(`TMDB 片单同步失败：${error.message || "请稍后重试"}`);
    }
  }

  async function refreshTmdbTrackedItems(options = {}) {
    const automatic = options.automatic === true;
    const account = activeAccountId();
    const tracked = consultations.filter((item) => item.tmdbId && tmdbMediaType(item) !== "movie");
    const automaticTargets = tracked
      .filter((item) => !["看过的剧", "暂停/弃剧", "已归档"].includes(item.status))
      .sort((left, right) => Number(right.status === "正在看") - Number(left.status === "正在看")
        || Number(right.updatedAt || 0) - Number(left.updatedAt || 0))
      .slice(0, 24);
    const targets = automatic ? automaticTargets : tracked;
    if (!targets.length) {
      if (automatic) return;
      setTmdbStatus("当前没有可刷新的 TMDB 剧集。");
      return;
    }
    setTmdbStatus(automatic
      ? `正在刷新 ${targets.length} 部近期剧集更新...`
      : `正在刷新 ${targets.length} 部剧集更新...`);
    try {
      const settled = [];
      let cursor = 0;
      const worker = async () => {
        while (cursor < targets.length) {
          const item = targets[cursor++];
          try {
            const response = await fetch(`/api/tmdb/details?id=${encodeURIComponent(item.tmdbId)}&type=${encodeURIComponent(tmdbMediaType(item))}`);
            const text = await response.text();
            const data = text ? JSON.parse(text) : {};
            if (!response.ok) throw new Error(data.error || `${item.title} 更新失败`);
            settled.push({ status: "fulfilled", value: { key: consultationKey(item), item: data } });
          } catch (reason) {
            settled.push({ status: "rejected", reason });
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, targets.length) }, worker));
      const freshByKey = new Map(settled
        .filter((result) => result.status === "fulfilled")
        .map((result) => [result.value.key, result.value.item]));
      if (!freshByKey.size) throw settled.find((result) => result.status === "rejected")?.reason || new Error("没有刷新到剧集更新");
      if (activeAccountId() !== account) return;
      const current = mergedWatchState(cloudCollectionSaveRef.current, { consultations, watchCheckins });
      const refreshedItems = current.consultations.map((item) => {
        const fresh = freshByKey.get(consultationKey(item));
        return fresh ? mergeTmdbFields(item, fresh) : item;
      });
      const next = syncConsultationStatusFromWatchCheckins(refreshedItems, current.watchCheckins);
      setConsultations(next);
      persist("consultations", next);
      setTmdbStatus(`剧集更新已刷新：${freshByKey.size}/${targets.length} 部`);
    } catch (error) {
      setTmdbStatus(`剧集更新刷新失败：${error.message || "请稍后重试"}`);
    }
  }

  function saveDietRecords(next) {
    setDietRecords(next);
    persist("dietRecords", next);
  }

  function addWater(cups) {
    const amount = cups * cupSize;
    const cupCount = Math.max(1, Math.round(Number(cups) || 1));
    const next = [{
      id: crypto.randomUUID(),
      type: "water",
      cups,
      amount,
      date: todayKey(),
      time: clock.slice(0, 5),
    }, ...dietRecords];
    saveDietRecords(next);
    changePetSupply("water", cupCount, `饮水已记录，伸展互动 +${cupCount}。`, "reward");
  }

  function saveWaterTarget(value) {
    setWaterTarget(value);
    persist("waterTarget", value);
  }

  function addMeal(item) {
    const next = [{
      id: crypto.randomUUID(),
      type: "meal",
      date: todayKey(),
      time: clock.slice(0, 5),
      ...item,
    }, ...dietRecords];
    saveDietRecords(next);
    changePetSupply("cat", 1, "饮食已记录，吃饭互动 +1。", "reward");
  }

  function deleteDietRecord(id) {
    markDeleted("dietRecords", id);
    saveDietRecords(dietRecords.filter((item) => item.id !== id));
  }

  function saveExerciseRecords(next) {
    setExerciseRecords(next);
    persist('exerciseRecords', next);
  }

  function quickRecordState(names = []) {
    const current = { dietRecords, exerciseRecords, weightRecords, notes, plans, habits, anniversaries, lifeGoals, consultations, watchCheckins, assetRecords: assetItems, subscriptionRecords, travelRecords };
    const state = Object.fromEntries(Object.entries(current).map(([name, fallback]) => [name, readStorage(name, fallback)]));
    state.fundPortfolio = readStorage('fundPortfolio', []);
    state.indexTrackerItems = readStorage('indexTrackerItems', indexTrackerItems);
    names.filter((name) => name.startsWith('done:')).forEach((name) => { state[name] = readStorage(name, name === `done:${todayKey()}` ? done : {}); });
    return state;
  }

  function prepareQuickRecords(drafts) {
    const habitDates = drafts.filter((draft) => draft.kind === 'habit' && draft.action === 'complete').map((draft) => `done:${draft.value.date || todayKey()}`);
    const state = quickRecordState(habitDates);
    const prepared = planQuickRecordChanges(drafts, state);
    return { ...prepared, basis: Object.fromEntries(Object.keys(prepared.collections).map((name) => [name, state[name] || (name.startsWith('done:') ? {} : [])])) };
  }

  function commitQuickStorage(values) {
    // 先保留原始字节，整批落盘后再更新界面和排队同步，避免重试时重复记账。
    const written = [];
    try {
      for (const [name, value] of Object.entries(values)) {
        const storageKey = key(name);
        const previous = localStorage.getItem(storageKey);
        if (value === null) localStorage.removeItem(storageKey);
        else if (name === 'fundCodes') localStorage.setItem(storageKey, value);
        else writeStorage(name, value);
        written.push([storageKey, previous]);
      }
    } catch {
      let restored = true;
      for (const [storageKey, previous] of written.reverse()) {
        try {
          if (previous === null) localStorage.removeItem(storageKey);
          else localStorage.setItem(storageKey, previous);
        } catch { restored = false; }
      }
      if (!restored) throw new Error('部分记录可能已写入，请先核对各栏目，避免重复保存。');
      throw new Error('本机存储写入失败，原记录已保留，请检查存储空间。');
    }
    for (const [name, value] of Object.entries(values)) {
      if (value !== null) persist(name, value, { localSaved: true });
    }
  }

  function writeQuickCollections({ collections, changes, rewards, deleted = [], undo = false }) {
    const values = {};
    for (const { collection, id } of deleted) {
      const name = syncDeletedKey(collection);
      values[name] = uniqueIds([...(values[name] || readDeletedIds(collection)), id]);
    }
    const now = Date.now();
    for (const [name, value] of Object.entries(collections)) {
      const touched = new Set(changes.filter(change => change.collection === name).map(change => change.after.id));
      if (!touched.size) continue;
      values[name] = Array.isArray(value) ? value.map(item => touched.has(item.id) ? stampItem(item, now) : item) : value;
    }
    if (values.fundPortfolio) {
      values.fundCodes = values.fundPortfolio.map(item => item.code).join(',');
      values.fundCache = null;
    }
    if (values.indexTrackerItems) values.indexTrackerCache = null;
    const history = { ...readStorage('petRewardHistory', {}) };
    const actualRewards = rewards.filter(reward => {
      if (!reward.key) return true;
      if (undo) delete history[reward.key];
      else if (history[reward.key]) return false;
      else history[reward.key] = nowText();
      return true;
    });
    if (actualRewards.some(reward => reward.key)) values.petRewardHistory = history;
    if (actualRewards.length) {
      const supplies = normalizePetSupplies(readStorage('petSupplies', petSupplies));
      for (const { type, amount } of actualRewards) supplies[type] = Math.max(0, supplies[type] + (undo ? -amount : amount));
      values.petSupplies = supplies;
      values.petSuppliesUpdatedAt = now;
    }
    commitQuickStorage(values);
    const setters = { dietRecords: setDietRecords, exerciseRecords: setExerciseRecords, weightRecords: setWeightRecords, notes: setNotes, plans: setPlans, habits: setHabits, anniversaries: setAnniversaries, lifeGoals: setLifeGoals, consultations: setConsultations, watchCheckins: setWatchCheckins, assetRecords: setAssetItems, subscriptionRecords: setSubscriptionRecords, travelRecords: setTravelRecords };
    for (const [name, value] of Object.entries(values)) {
      setters[name]?.(value);
      if (name === `done:${todayKey()}`) setDone(value);
      if (name === 'fundPortfolio') setFundSnapshotRevision(current => current + 1);
    }
    if (values.petSupplies) {
      setPetSupplies(values.petSupplies);
      setPetAction({ type: undo ? 'idle' : 'reward', text: undo ? '已撤销本次记录和奖励。' : '相关记录已更新，鲸鱼娘收到了奖励。', startedAt: now });
    }
    return actualRewards;
  }

  function saveQuickRecords(prepared) {
    const state = quickRecordState(Object.keys(prepared.basis));
    if (Object.entries(prepared.basis).some(([name, before]) => JSON.stringify(state[name]) !== JSON.stringify(before))) throw new Error('相关记录刚刚发生了变化，请重新识别并核对后保存。');
    return { changes: prepared.changes, rewards: writeQuickCollections(prepared) };
  }

  function undoQuickRecords(receipt) {
    const state = quickRecordState(receipt.changes.map((change) => change.collection));
    const reversed = undoQuickRecordChanges(receipt.changes, state);
    if (reversed.skipped) throw new Error('本批记录中有内容已被后续修改或删除，无法整批撤销；请在对应页面调整。');
    writeQuickCollections({ ...receipt, ...reversed, undo: true });
    return '已撤销本次记录，相关统计已恢复。';
  }

  function openQuickRecord(record) {
    if (record.kind === 'water' || record.kind === 'meal') setDietView(record.kind === 'water' ? 'water' : 'calories');
    if (record.kind === 'weight' || record.kind === 'exercise') setExerciseView(record.kind === 'weight' ? 'weight' : 'exercise');
    if (['task', 'habit', 'anniversary'].includes(record.kind)) setArrangementView({ task: 'tasks', habit: 'habits', anniversary: 'anniversaries' }[record.kind]);
    if (['asset', 'subscription', 'travel'].includes(record.kind)) {
      setAssetSection({ asset: 'assets', subscription: 'subscriptions', travel: 'travel' }[record.kind]);
      if (record.kind === 'asset') setAssetView(record.value.status || '服役中');
    }
    if (record.kind === 'fund' || record.kind === 'index') setMarketView(record.kind === 'fund' ? 'funds' : 'indexes');
    const recent = record.kind === 'watch' && recentWatchedMedia([], [record.value], todayKey()).length;
    switchPage(record.page, recent ? 'recent' : 'today');
  }

  function addExercise(item) {
    const next = [{
      id: crypto.randomUUID(),
      date: item.date || todayKey(),
      time: item.time || clock.slice(0, 5),
      ...item,
    }, ...exerciseRecords];
    saveExerciseRecords(next);
    changePetSupply('bone', 1, '运动已记录，零食包 +1。', 'reward');
  }

  function deleteExerciseRecord(id) {
    markDeleted('exerciseRecords', id);
    saveExerciseRecords(exerciseRecords.filter((item) => item.id !== id));
  }

  function saveWeightRecords(next) {
    setWeightRecords(next);
    persist('weightRecords', next);
  }

  function addWeight(item) {
    const nextItem = {
      id: item.id || crypto.randomUUID(),
      date: item.date || todayKey(),
      time: clock.slice(0, 5),
      weight: Math.round(Number(item.weight || 0) * 100) / 100,
      updatedAt: Date.now(),
    };
    const index = weightRecords.findIndex((record) => record.id === nextItem.id || record.date === nextItem.date);
    const next = index < 0
      ? [nextItem, ...weightRecords]
      : weightRecords.map((record, currentIndex) => (
        currentIndex === index
          ? { ...record, ...nextItem, id: record.id }
          : record
      ));
    saveWeightRecords(next);
  }

  function deleteWeightRecord(id) {
    markDeleted('weightRecords', id);
    saveWeightRecords(weightRecords.filter((item) => item.id !== id));
  }


  function addHabit(event) {
    event.preventDefault();
    const title = String(new FormData(event.currentTarget).get("title") || "").trim();
    if (!title) return;
    const next = [{ id: crypto.randomUUID(), title }, ...habits];
    setHabits(next);
    persist("habits", next);
    event.currentTarget.reset();
  }

  function toggleHabit(id) {
    const date = todayKey();
    const current = doneDayRef.current === date ? done : readStorage(`done:${date}`, {});
    const completed = !current[id];
    const next = { ...current, [id]: completed };
    doneDayRef.current = date;
    setDone(next);
    persist(`done:${date}`, next);
    if (completed) rewardPetOnce(`habit:${date}:${id}`, "toy", 1, "打卡完成，加油互动 +1。");
  }

  function deleteHabit(id) {
    const nextHabits = habits.filter((item) => item.id !== id);
    const date = todayKey();
    const nextDone = { ...(doneDayRef.current === date ? done : readStorage(`done:${date}`, {})) };
    const nextDeletedHabitIds = uniqueIds([...readStorage("deletedHabitIds", []), id]);
    const nextLegacyCheckins = readStorage("checkins", []).filter((item) => item.id !== id);
    markDeleted("habits", id);
    delete nextDone[id];
    setHabits(nextHabits);
    doneDayRef.current = date;
    setDone(nextDone);
    persist("habits", nextHabits);
    persist("deletedHabitIds", nextDeletedHabitIds);
    writeStorage("checkins", nextLegacyCheckins);
    persist(`done:${date}`, nextDone);
  }

  function addTask(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const title = String(data.get("title") || "").trim();
    if (!title) return;
    const next = [{
      id: crypto.randomUUID(),
      date: todayKey(),
      title,
      priority: "中",
      status: "未完成",
      note: String(data.get("note") || ""),
      reminderAt: String(data.get("reminderAt") || ""),
      reminderSentAt: "",
      time: nowText(),
    }, ...plans];
    setPlans(next);
    persist("plans", next);
    event.currentTarget.reset();
    event.currentTarget.closest("details").open = false;
  }


  function addLifeGoal(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const title = String(data.get("title") || "").trim();
    const targetDate = String(data.get("targetDate") || "");
    if (!title || !targetDate) return;
    const next = [{ id: crypto.randomUUID(), title, targetDate, items: [] }, ...lifeGoals];
    setLifeGoals(next);
    persist("lifeGoals", next);
    event.currentTarget.reset();
    event.currentTarget.closest("details").open = false;
  }

  function addLifeItem(event, goalId) {
    event.preventDefault();
    const title = String(new FormData(event.currentTarget).get("itemTitle") || "").trim();
    if (!title) return;
    const next = lifeGoals.map((goal) => goal.id === goalId ? stampItem({ ...goal, items: [...goal.items, { id: crypto.randomUUID(), title, completed: false }] }) : goal);
    setLifeGoals(next);
    persist("lifeGoals", next);
    event.currentTarget.reset();
  }

  function toggleLifeItem(goalId, itemId) {
    const next = lifeGoals.map((goal) => goal.id === goalId ? stampItem({ ...goal, items: goal.items.map((item) => item.id === itemId ? { ...item, completed: !item.completed } : item) }) : goal);
    setLifeGoals(next);
    persist("lifeGoals", next);
  }

  function deleteLifeItem(goalId, itemId) {
    const next = lifeGoals.map((goal) => goal.id === goalId ? stampItem({ ...goal, items: goal.items.filter((item) => item.id !== itemId) }) : goal);
    setLifeGoals(next);
    persist("lifeGoals", next);
  }

  function updateLifeItem(goalId, itemId, title) {
    const next = lifeGoals.map((goal) => goal.id === goalId ? stampItem({ ...goal, items: goal.items.map((item) => item.id === itemId ? { ...item, title } : item) }) : goal);
    setLifeGoals(next);
    persist("lifeGoals", next);
  }

  function deleteLifeGoal(goalId) {
    const next = lifeGoals.filter((goal) => goal.id !== goalId);
    setLifeGoals(next);
    persist("lifeGoals", next);
  }

  function addAnniversary(event, id = null) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const existing = id ? anniversaries.find((item) => item.id === id) : null;
    if (id && !existing) return false;
    const title = String(data.get("title") || "").trim();
    const date = String(data.get("date") || "");
    const type = String(data.get("type") || "countdown");
    const repeat = String(data.get("repeat") || (type === "countdown" ? "once" : type === "recurring" ? "monthly" : "annual"));
    const recurring = type === "recurring" || ["weekly", "monthly", "quarterly"].includes(repeat);
    const calendarType = recurring ? "solar" : String(data.get("calendarType") || "solar");
    const icon = anniversaryIcon({ type, icon: String(data.get("icon") || "") }).id;
    const startDate = type === "countdown" && !recurring ? String(data.get("startDate") || "") : "";
    const holidayAdvance = recurring && repeat === "monthly" && data.getAll("holidayAdvance").includes("before-workday") ? "before-workday" : recurring && repeat === "monthly" && data.has("holidayAdvance") ? "none" : "";
    if (!title || !date) return;
    if (startDate && startDate > date) {
      event.currentTarget.elements.namedItem("startDate").setCustomValidity("起始日期不能晚于目标日期");
      event.currentTarget.reportValidity();
      return false;
    }
    const nextItem = { ...existing, id: existing?.id || crypto.randomUUID(), title, date, type, repeat, calendarType, icon, startDate };
    if (holidayAdvance) nextItem.holidayAdvance = holidayAdvance;
    else delete nextItem.holidayAdvance;
    const savedItem = stampItem(nextItem);
    const next = existing ? anniversaries.map((item) => item.id === id ? savedItem : item) : [savedItem, ...anniversaries];
    setAnniversaries(next);
    persist("anniversaries", next);
    event.currentTarget.reset();
    return true;
  }

  function updateAnniversaryIcon(id, icon) {
    if (!anniversaryIcons.some((entry) => entry.id === icon)) return;
    const next = anniversaries.map((item) => item.id === id ? stampItem({ ...item, icon }) : item);
    setAnniversaries(next);
    persist("anniversaries", next);
  }

  function restoreAnniversary(id) {
    const next = anniversaries.map((item) => item.id === id ? stampItem({ ...item, archived: false }) : item);
    setAnniversaries(next);
    persist("anniversaries", next);
  }

  function restoreDefaultHolidays() {
    const restored = restoreDefaultChineseHolidays(anniversaries, readDeletedIds("anniversaries"));
    persistDeletedIds("anniversaries", restored.deletedIds);
    setAnniversaries(restored.items);
    persist("anniversaries", restored.items);
    setSyncStatus(`已恢复默认节日 · ${nowText()}`);
  }

  function deleteAnniversary(id) {
    markDeleted("anniversaries", id);
    const next = anniversaries.filter((item) => item.id !== id);
    setAnniversaries(next);
    persist("anniversaries", next);
  }

  function togglePlan(id, previousStatus = "未完成") {
    const target = plans.find((plan) => plan.id === id);
    if (!target) return false;
    const completed = target.status !== "已完成";
    const next = plans.map((plan) => plan.id === id ? stampItem({ ...plan, status: completed ? "已完成" : previousStatus }) : plan);
    try { persist("plans", next); }
    catch { setPlanError("任务未更新，请检查本机存储后重试。"); return false; }
    setPlanError("");
    setPlans(next);
    if (completed) {
      try { rewardPetOnce(`task:${id}`, "toy", 1, "完成一个任务，加油互动 +1。"); }
      catch { setPlanError("任务已完成，宠物奖励未能保存。"); }
    }
    return true;
  }

  function deletePlan(id) {
    markDeleted("plans", id);
    const next = plans.filter((plan) => plan.id !== id);
    setPlans(next);
    persist("plans", next);
  }

  function saveBookShelf(next) {
    setBookShelf(next);
    persist("bookShelf", next);
  }

  function importLedgerEntries(entries) {
    const stored = JSON.parse(localStorage.getItem(key("ledgerRecords")) || "[]");
    if (JSON.stringify(stored) !== JSON.stringify(ledgerRecords)) throw new Error("本机账单有变化，请刷新后重新核对。");
    const updatedAt = Date.now();
    const next = [...entries.map(item => ({ ...item, updatedAt })), ...stored];
    try { writeStorage("ledgerRecords", next); }
    catch { throw new Error("本机空间不足或无法写入。本次未导入，请检查可用空间。"); }
    setLedgerRecords(next);
  }

  function saveLedgerEntry(entry) {
    // Keep the ledger out of persist(), which queues writes for signed-in accounts.
    const next = JSON.parse(localStorage.getItem(key("ledgerRecords")) || "[]").filter(item => item.id !== entry.id && !item.deleted);
    if (!entry.deleted) next.unshift({ ...entry, updatedAt: Date.now() });
    writeStorage("ledgerRecords", next);
    setLedgerRecords(next);
  }

  function saveCinemaTicket(ticket) {
    const previous = cinemaTickets.find(item => item.id === ticket.id);
    const updatedAt = Math.max(Date.now(), itemUpdatedAt(previous) + 1);
    const next = [{ ...ticket, updatedAt }, ...cinemaTickets.filter(item => item.id !== ticket.id)];
    persist("cinemaTickets", next);
    setCinemaTickets(next);
  }

  function deleteCinemaTicket(id) {
    // Keep only the ID and timestamp so an older device cannot undo a deletion or a later restore.
    saveCinemaTicket({ id, deleted: true });
  }

  function restoreCinemaTickets(tickets) {
    const current = new Map(cinemaTickets.map(item => [item.id, item]));
    const now = Date.now();
    const restored = tickets.map(ticket => {
      const previous = current.get(ticket.id);
      if (previous && !previous.deleted) return ticket;
      return { ...ticket, updatedAt: Math.max(now, itemUpdatedAt(previous) + 1) };
    });
    const next = mergeById(restored, cinemaTickets, true);
    persist("cinemaTickets", next);
    setCinemaTickets(next);
  }

  function deleteBookFromShelf(id) {
    markDeleted("bookShelf", id);
    saveBookShelf(bookShelf.filter((book) => book.id !== id));
  }

  function saveNote(note) {
    const existing = notes.some((item) => item.id === note.id);
    const next = existing
      ? mapItemsById(notes, note.id, () => note)
      : [note, ...notes];
    persist("notes", next);
    setNotes(next);
    if (!existing) rewardPetOnce(`note:${note.id}`, "gift", 1, "笔记已保存，礼物盒 +1。");
  }

  useEffect(() => {
    if (!androidApp || activePage !== "today") return;
    const keepNoteVisible = () => {
      const input = document.activeElement;
      if (input?.matches(".quick-note-compose textarea")) input.scrollIntoView({ block: "nearest", behavior: "instant" });
    };
    window.addEventListener("resize", keepNoteVisible);
    return () => window.removeEventListener("resize", keepNoteVisible);
  }, [androidApp, activePage]);

  useEffect(() => {
    if (!androidApp || !quickNoteSaved) return;
    const timer = setTimeout(() => setQuickNoteStatus(""), 1600);
    return () => clearTimeout(timer);
  }, [androidApp, quickNoteSaved]);

  function addQuickNote(event) {
    event.preventDefault();
    const input = event.currentTarget.elements.note;
    const [title, ...lines] = String(input.value || "").trim().split("\n");
    if (!title) return;
    const note = {
      id: crypto.randomUUID(),
      type: "idea",
      title,
      ...(lines.length ? { content: lines.join("\n") } : {}),
      date: todayKey(),
      time: nowText(),
      tags: ["闪念"],
    };
    const next = [note, ...notes];
    try {
      persist("notes", next);
      setNotes(next);
      input.value = "";
      if (input.tagName === "TEXTAREA") input.blur();
      setQuickNoteReady(false);
      setQuickNoteStatus("已保存到本机 · 想法笔记");
    } catch {
      setQuickNoteStatus("保存失败，内容已保留，请检查本机存储后重试。");
      return;
    }
    rewardPetOnce(`note:${note.id}`, "gift", 1, "闪念已保存，礼物盒 +1。");
  }

  function deleteNote(id) {
    markDeleted("notes", id);
    const next = notes.filter((note) => note.id !== id);
    setNotes(next);
    persist("notes", next);
  }

  function editNote(item) {
    setNoteEditStatus("");
    setEditing({ kind: "note", item });
    switchPage("notes");
  }

  function saveConsultation(item) {
    const oldItem = consultations.find((record) => record.id === item.id);
    const nextItem = oldItem ? { ...oldItem, ...item, updatedAt: Date.now() } : stampItem(item);
    if (!oldItem || item.review !== oldItem.review) nextItem.reviewUpdatedAt = Date.now();
    const next = dedupeConsultations(consultations.some((record) => record.id === item.id)
      ? mapItemsById(consultations, item.id, () => nextItem)
      : [nextItem, ...consultations]);
    setConsultations(next);
    persist("consultations", next);
    if (nextItem.status === "看过的剧" && oldItem?.status !== "看过的剧") {
      if (tmdbMediaType(nextItem) === "movie") rewardWatchedMovie(item.id);
      else rewardPetOnce(`watch:${item.id}`, "stick", 1, "看完一部内容，招呼互动 +1。");
    }
  }

  function checkinWatchItem({ id, mode = "legacy", episode, rating, date, season, episodes = [], episodeCount = 0, episodeNumbers = [] }) {
    const item = consultations.find((record) => record.id === id);
    if (!item) return;
    const watchedAt = date || todayKey();
    const time = nowText();

    if (mode === "season-progress" || mode === "season-rating") {
      const seasonKey = String(Number(season) || 0);
      if (seasonKey === "0") return;
      const normalizedEpisodes = Array.from(new Set((Array.isArray(episodes) ? episodes : []).map(Number).filter((episodeNumber) => episodeNumber > 0))).sort((a, b) => a - b);
      const changedAt = Date.now();
      const previousEpisodes = new Set((item.seasonProgress?.[seasonKey] || []).map(Number));
      const related = watchCheckins.filter(record => String(record.consultationId) === String(id));
      const sourceEpisodes = new Set(related.filter(record => record.mode === "season").flatMap(record => (record.traktHistory || []).filter(event => event.sourceActive !== false && String(event.mappedSeason ?? record.season) === seasonKey).map(event => Number(event.mappedEpisode ?? event.episode))));
      const oldManual = new Set(item.manualSeasonProgress?.[seasonKey]?.episodes || [...previousEpisodes].filter(value => !sourceEpisodes.has(value)));
      const manualEpisodes = normalizedEpisodes.filter(value => oldManual.has(value) || !sourceEpisodes.has(value));
      const manualSeasonProgress = { ...item.manualSeasonProgress, [seasonKey]: { episodes: manualEpisodes, updatedAt: changedAt } };
      const seasonRatingOverrides = { ...item.seasonRatingOverrides };
      if (mode === "season-rating") seasonRatingOverrides[seasonKey] = { mode: "manual", value: String(rating ?? ""), updatedAt: changedAt };
      const seasonProgress = { ...(item.seasonProgress && typeof item.seasonProgress === "object" ? item.seasonProgress : {}), [seasonKey]: normalizedEpisodes };
      const seasonRatings = { ...(item.seasonRatings && typeof item.seasonRatings === "object" ? item.seasonRatings : {}) };
      if (mode === "season-rating") seasonRatings[seasonKey] = String(rating);
      const previousEpisodeCount = Number(item.seasonEpisodeCounts?.[seasonKey]) || 0;
      const currentEpisodeCount = Number(episodeCount) || 0;
      const seasonEpisodeCounts = {
        ...(item.seasonEpisodeCounts && typeof item.seasonEpisodeCounts === "object" ? item.seasonEpisodeCounts : {}),
        [seasonKey]: currentEpisodeCount || previousEpisodeCount,
      };
      const knownSeasons = Array.isArray(item.seasons) ? item.seasons : [];
      const seasonEpisodeNumbers = { ...item.seasonEpisodeNumbers, ...(episodeNumbers.length ? { [seasonKey]: episodeNumbers } : {}) };
      const allSeasonsComplete = currentEpisodeCount > 0 && knownSeasons.length > 0 && knownSeasons.every((seasonItem) => {
        const key = String(seasonItem.seasonNumber);
        const count = Number(seasonItem.episodeCount || seasonEpisodeCounts[key] || 0);
        return hasCompleteEpisodeSet(seasonProgress[key], count, seasonEpisodeNumbers[key]);
      });
      const nextStatus = allSeasonsComplete ? "看过的剧" : normalizedEpisodes.length ? "正在看" : item.status || "想看的剧";
      const next = consultations.map((record) => record.id === id ? {
        ...record,
        status: nextStatus,
        currentSeason: seasonKey,
        currentEpisode: normalizedEpisodes.length ? String(Math.max(...normalizedEpisodes)) : record.currentEpisode || "",
        watchedDate: watchedAt,
        seasonProgress,
        seasonRatings,
        seasonRatingOverrides,
        manualSeasonProgress,
        seasonEpisodeCounts,
        seasonEpisodeNumbers,
        time,
        updatedAt: Date.now(),
      } : record);
      setConsultations(next);
      persist("consultations", next);
      const existing = watchCheckins.find((record) => record.mode === "season" && String(record.consultationId) === String(id) && String(record.season) === seasonKey);
      const seasonRecord = {
        ...existing,
        id: existing?.id || crypto.randomUUID(),
        consultationId: item.id,
        tmdbId: item.tmdbId || "",
        tmdbMediaType: tmdbMediaType(item),
        title: item.title || "",
        titleZh: item.titleZh || "",
        originalTitle: item.originalTitle || "",
        posterUrl: item.posterUrl || "",
        type: item.type || "剧集",
        mode: "season",
        season: seasonKey,
        episodes: normalizedEpisodes,
        manualEpisodes,
        traktHidden: normalizedEpisodes.length === 0 && Boolean(existing?.traktHistory?.length),
        traktHistory: existing?.traktHistory?.map(event => {
          const mapped = Number(event.mappedEpisode ?? event.episode);
          if (String(event.mappedSeason ?? existing.season) !== seasonKey || !previousEpisodes.has(mapped) && !normalizedEpisodes.includes(mapped)) return event;
          const excluded = !normalizedEpisodes.includes(mapped);
          return excluded === Boolean(event.excluded) ? event : { ...event, excluded, excludedAt: changedAt };
        }),
        episodeCount: currentEpisodeCount || previousEpisodeCount,
        episodeNumbers: seasonEpisodeNumbers[seasonKey] || [],
        seasonRating: seasonRatings[seasonKey] || "",
        rating: seasonRatings[seasonKey] || "",
        tmdbRating: item.tmdbRating || "",
        date: watchedAt,
        time,
        updatedAt: changedAt,
      };
      const nextWatchCheckins = upsertWatchCheckin(watchCheckins, seasonRecord);
      setWatchCheckins(nextWatchCheckins);
      persist("watchCheckins", nextWatchCheckins);
      normalizedEpisodes.filter((episodeNumber) => !previousEpisodes.has(episodeNumber)).forEach((episodeNumber) => {
        rewardPetOnce(`watch-checkin:${id}:${seasonKey}:${episodeNumber}`, "stick", 1, "看完一集电视剧，招呼互动 +1。");
      });
      return;
    }

    if (mode === "movie") {
      const next = consultations.map((record) => record.id === id ? { ...record, rating: rating || "", ratingOverride: { mode: "manual", value: String(rating || ""), updatedAt: Date.now() }, manualWatched: { value: true, updatedAt: Date.now() }, status: "看过的剧", watchedDate: watchedAt, time, updatedAt: Date.now() } : record);
      setConsultations(next);
      persist("consultations", next);
      const existing = watchCheckins.find((record) => record.mode === "movie" && String(record.consultationId) === String(id));
      const movieRecord = {
        ...existing,
        id: existing?.id || crypto.randomUUID(),
        consultationId: item.id,
        tmdbId: item.tmdbId || "",
        tmdbMediaType: "movie",
        title: item.title || "",
        titleZh: item.titleZh || "",
        originalTitle: item.originalTitle || "",
        posterUrl: item.posterUrl || "",
        type: "电影",
        mode: "movie",
        manualWatched: true,
        traktHidden: false,
        rating: rating || "",
        tmdbRating: item.tmdbRating || "",
        date: watchedAt,
        time,
        updatedAt: Date.now(),
      };
      const nextWatchCheckins = upsertWatchCheckin(watchCheckins, movieRecord);
      setWatchCheckins(nextWatchCheckins);
      persist("watchCheckins", nextWatchCheckins);
      rewardWatchedMovie(id);
      return;
    }

    const isMovie = tmdbMediaType(item) === "movie";
    const currentEpisode = Number(item.currentEpisode || 0);
    const legacyEpisodes = isMovie ? [] : parseEpisodeList(episode, currentEpisode + 1);
    const maxEpisode = isMovie ? currentEpisode : Math.max(...legacyEpisodes);
    const total = Number(item.totalEpisodes || 0);
    const nextStatus = isMovie || (total > 0 && maxEpisode >= total) ? "看过的剧" : "正在看";
    const next = consultations.map((record) => record.id === id ? {
      ...record, rating: rating === undefined ? record.rating : String(rating || ""),
      ...(rating === undefined ? {} : { ratingOverride: { mode: "manual", value: String(rating || ""), updatedAt: Date.now() } }),
      ...(isMovie ? { manualWatched: { value: true, updatedAt: Date.now() } } : { manualSeasonProgress: { ...record.manualSeasonProgress, [record.season || "1"]: { episodes: [...new Set([...(record.manualSeasonProgress?.[record.season || "1"]?.episodes || []), ...legacyEpisodes])], updatedAt: Date.now() } } }),
      status: nextStatus, currentEpisode: isMovie ? record.currentEpisode || "" : String(maxEpisode), watchedDate: watchedAt, time, updatedAt: Date.now(),
    } : record);
    setConsultations(next);
    persist("consultations", next);
    const checkedEpisodes = isMovie ? [""] : legacyEpisodes;
    const newCheckins = checkedEpisodes.map((checkedEpisode) => ({ id: crypto.randomUUID(), consultationId: item.id, title: item.title || "", posterUrl: item.posterUrl || item.imageUrl || "", type: isMovie ? "电影" : "剧集", episode: String(checkedEpisode), rating: rating || "", tmdbRating: item.tmdbRating || "", date: watchedAt, time }));
    const nextWatchCheckins = dedupeWatchCheckins([...watchCheckins, ...newCheckins]);
    setWatchCheckins(nextWatchCheckins);
    persist("watchCheckins", nextWatchCheckins);
    checkedEpisodes.forEach((checkedEpisode) => {
      if (isMovie) rewardWatchedMovie(id);
      else rewardPetOnce(`watch-checkin:${id}:${item.season || 1}:${checkedEpisode}`, "stick", 1, "看完一集电视剧，招呼互动 +1。");
    });
  }

  function addAsset({ name, price, purchaseDate, category, status, saleDate, salePrice, retirementDate, notes, icon }) {
    const item = stampItem({
      id: crypto.randomUUID(),
      name: String(name || "").trim(),
      price: Number(price) || 0,
      purchaseDate: purchaseDate || todayKey(),
      category: category || "",
      status: status || "服役中",
      saleDate: saleDate || "",
      salePrice: salePrice === "" ? "" : Number(salePrice),
      retirementDate: retirementDate || "",
      notes: notes || "",
      icon: icon || "thiings:box",
    });
    const next = [...assetItems, item];
    setAssetItems(next);
    persist("assetRecords", next);
  }

  function updateAsset(id, updates) {
    const next = assetItems.map((item) => item.id === id ? stampItem({ ...item, ...updates, time: nowText() }) : item);
    setAssetItems(next);
    persist("assetRecords", next);
  }

  function deleteAsset(id) {
    markDeleted("assetRecords", id);
    const next = assetItems.filter((item) => item.id !== id);
    setAssetItems(next);
    persist("assetRecords", next);
  }

  function reorderAssets(ids, status) {
    const nextIds = reorderAssetIds(assetItems, assetOrder.ids, ids, status);
    const next = { ids: nextIds, updatedAt: Date.now() };
    setAssetOrder(next);
    persist("assetOrder", next);
  }

  function addSubscription(values) {
    const item = stampItem({ id: crypto.randomUUID(), ...values });
    const next = [item, ...subscriptionRecords];
    setSubscriptionRecords(next);
    persist("subscriptionRecords", next);
  }

  function updateSubscription(id, updates) {
    const next = subscriptionRecords.map((item) => item.id === id ? stampItem({ ...item, ...updates }) : item);
    setSubscriptionRecords(next);
    persist("subscriptionRecords", next);
  }

  function deleteSubscription(id) {
    markDeleted("subscriptionRecords", id);
    const next = subscriptionRecords.filter((item) => item.id !== id);
    setSubscriptionRecords(next);
    persist("subscriptionRecords", next);
  }

  function addTravel(values) {
    const item = stampItem({ id: crypto.randomUUID(), ...values });
    const next = [item, ...travelRecords];
    setTravelRecords(next);
    persist("travelRecords", next);
  }

  function updateTravel(id, updates) {
    const next = travelRecords.map((item) => item.id === id ? stampItem({ ...item, ...updates }) : item);
    setTravelRecords(next);
    persist("travelRecords", next);
  }

  function deleteTravel(id) {
    markDeleted("travelRecords", id);
    const next = travelRecords.filter((item) => item.id !== id);
    setTravelRecords(next);
    persist("travelRecords", next);
  }

  function deleteWatchCheckin(recordId) {
    const record = watchCheckins.find((item) => item.id === recordId);
    if (record?.traktHistory?.length) {
      const updatedAt = Date.now();
      const retained = { ...record, manualEpisodes: [], manualWatched: false, episodes: [], traktHidden: true, updatedAt, traktHistory: record.traktHistory.map(event => ({ ...event, excluded: true, excludedAt: updatedAt })) };
      const nextWatchCheckins = watchCheckins.map(item => item.id === recordId ? retained : item);
      const nextConsultations = reconcileWatchProgress(consultations.map(item => item.id === record.consultationId ? {
        ...item, updatedAt,
        ...(record.mode === "movie" ? { manualWatched: { value: false, updatedAt } } : { manualSeasonProgress: { ...item.manualSeasonProgress, [record.season]: { episodes: [], updatedAt } } }),
      } : item), nextWatchCheckins);
      setWatchCheckins(nextWatchCheckins);
      setConsultations(nextConsultations);
      persist("watchCheckins", nextWatchCheckins);
      persist("consultations", nextConsultations);
      return;
    }
    if (recordId) markDeleted("watchCheckins", recordId);
    const nextWatchCheckins = dedupeWatchCheckins(watchCheckins.filter((record) => record.id !== recordId));
    setWatchCheckins(nextWatchCheckins);
    persist("watchCheckins", nextWatchCheckins);
    if (record?.mode === "season" && record.consultationId && record.season) {
      const item = consultations.find((consultation) => String(consultation.id) === String(record.consultationId));
      if (item) {
        const seasonKey = String(record.season);
        const seasonProgress = { ...(item.seasonProgress || {}) };
        const seasonRatings = { ...(item.seasonRatings || {}) };
        const updatedAt = Date.now();
        delete seasonProgress[seasonKey];
        delete seasonRatings[seasonKey];
        const nextConsultations = consultations.map((consultation) => consultation.id === item.id ? {
          ...consultation,
          seasonProgress,
          seasonRatings,
          manualSeasonProgress: { ...item.manualSeasonProgress, [seasonKey]: { episodes: [], updatedAt } },
          seasonRatingOverrides: { ...item.seasonRatingOverrides, [seasonKey]: { mode: "manual", value: "", updatedAt } },
          status: "正在看",
          time: nowText(),
          updatedAt,
        } : consultation);
        setConsultations(nextConsultations);
        persist("consultations", nextConsultations);
      }
    }
  }
  function deleteConsultation(idOrItem) {
    const item = typeof idOrItem === "object" && idOrItem ? idOrItem : consultations.find((record) => record.id === idOrItem);
    const id = item?.id || idOrItem;
    const hasTraktSource = item?.source === "Trakt" || item?.source === "Ducklog" || item?.traktId || Object.keys(item?.traktRatingsByAccount || {}).length > 0 || watchCheckins.some(record => String(record.consultationId) === String(id) && record.traktHistory?.length);
    if (hasTraktSource) {
      const updatedAt = Date.now();
      const next = consultations.map(record => record.id === id ? { ...record, watchVisibility: { hidden: true, updatedAt }, updatedAt } : record);
      setConsultations(next);
      persist("consultations", next);
      return;
    }
    markDeleted("consultations", id);
    const next = consultations.filter((record) => record.id !== id);
    setConsultations(next);
    persist("consultations", next);
    const title = String(item?.title || "").trim().toLowerCase();
    const removedWatchCheckinIds = [];
    const nextWatchCheckins = watchCheckins.filter((record) => {
      const recordTitle = String(record.title || "").trim().toLowerCase();
      const titleMatched = !record.consultationId && !record.tmdbId && !record.traktId && !item?.tmdbId && !item?.traktId && title && recordTitle === title;
      const removed = String(record.consultationId || "") === String(id) || titleMatched;
      if (removed && record.id) removedWatchCheckinIds.push(record.id);
      return !removed;
    });
    if (removedWatchCheckinIds.length) persistDeletedIds("watchCheckins", [...readDeletedIds("watchCheckins"), ...removedWatchCheckinIds]);
    setWatchCheckins(nextWatchCheckins);
    persist("watchCheckins", nextWatchCheckins);
    if (!item?.tmdbId) return;
    rememberDeletedTmdbId(item);
    syncDeletedTmdbWatchlistToCloud();
  }

  function editConsultation(item) {
    setEditing({ kind: "consultation", item });
    switchPage("consultations");
  }

  function exportMarkdown() {
    const lines = [
      "# 七夜online导出",
      "",
      `导出时间：${new Date().toISOString()}`,
      "",
      "## 任务安排",
      ...plans.map((plan) => `- [${plan.status === "已完成" ? "x" : " "}] ${plan.date} ${plan.title}${plan.note ? `：${plan.note}` : ""}`),
      "",
      "## 纪念日",
      ...anniversaries.map((item) => {
        const progress = formatAnniversaryProgress(item);
        const typeLabel = anniversaryTypes.find((type) => type.id === (item.type || "memory"))?.label || "纪念日";
        return `- [${typeLabel}] ${item.date} ${item.calendarType === "lunar" ? "阴历" : "阳历"} ${item.title}：${progress.primary}，${progress.secondary}`;
      }),
      "",
      "## 记录",
      ...notes.map((note) => `### ${note.date} ${note.title}\n\n类型：${noteTypeLabel(note.type)}\n\n${note.content || ""}\n`),
      "",
      "## 观影记录",
      ...consultations.map((item) => `### ${item.title}\n\n分类：${item.status || "想看的剧"}\n\n类型：${item.type || "剧集"}\n\n评分：${item.rating || "未评分"}\n\n平台：${item.platform || item.source || ""}\n\n评价：${item.review || item.conclusion || ""}\n\n后续：${item.note || item.nextAction || ""}\n`),
      "",
      "## 票根纪念",
      ...visibleCinemaTickets.map(item => [
        `- ${item.date || "未记录日期"}${item.time ? ` ${item.time}` : ""} 《${item.titleZh || item.title || item.originalTitle || "未命名电影"}》`,
        item.cinema, item.language, item.format,
        item.hall && `影厅 ${item.hall}`, item.row && `排号 ${item.row}`, item.seat && `座号 ${item.seat}`,
        item.price !== "" && item.price != null && `¥${item.price}`, item.rating && `评分 ${item.rating}/10`,
      ].filter(Boolean).join(" · ")),
      "",
      "## 饮食记录",
      ...dietRecords.map((item) => item.type === "water" ? `- ${item.date} ${item.time} 喝水 ${item.cups || Number(item.amount || 0) / cupSize} 杯（${item.amount} ml）` : `- ${item.date} ${item.time} ${item.meal} ${item.title} ${item.calories} kcal`),
      "",
      "## 运动记录",
      ...exerciseRecords.map((item) => `- ${item.date} ${item.time} ${item.label} ${item.duration}分钟 ${item.calories}kcal`),
      "",
      "## 七夜书屋",
      ...bookShelf.map((item) => `- ${item.title}${item.author ? ` · ${item.author}` : ""} · ${item.status || "想读"} · 第 ${Number(item.currentChapter || 0)} 章${Number(item.totalChapters) > 0 ? ` / 共 ${Number(item.totalChapters)} 章` : ""}`),
      "",
      "## 订阅记录",
      ...subscriptionRecords.map((item) => `- ${item.title} ¥${item.price} · ${item.purchaseType}${item.billingCycle ? ` · ${item.billingCycle}` : ""} · 购买日期 ${item.purchaseDate}${item.endDate ? ` · 结束日期 ${item.endDate}` : ""}${item.usageNote ? ` · 使用说明：${item.usageNote}` : ""}`),
      "",
      "## 旅游记录",
      ...travelRecords.map((item) => `### ${item.destination}\n\n${item.city ? `城市：${item.city}\n\n` : ""}${item.startDate} 至 ${item.endDate || item.startDate}\n\n费用：${item.cost == null ? "未记录" : `¥${item.cost}`}\n\n${item.notes || ""}\n\n${(Array.isArray(item.checkins) ? item.checkins : []).map((spot) => `- ${spot.date} ${spot.name} · ${spot.rating ? `${spot.rating}/5 星` : "未评分"}\n  ${spot.review || ""}`).join("\n")}\n`),
      "",
      "## 体重记录",
      ...weightRecords.map((item) => `- ${item.date} ${item.time} ${formatWeight(item.weight)}kg`),
    ];
    const payload = {
      exportedAt: new Date().toISOString(),
      version: 1,
      plans,
      notes,
      consultations,
      watchCheckins,
      cinemaTickets: visibleCinemaTickets,
      assetRecords: assetItems,
      assetOrder,
      subscriptionRecords,
      travelRecords,
      dietRecords,
      exerciseRecords,
      weightRecords,
      anniversaries,
      lifeGoals,
      bookShelf,
      waterTarget,
      habits,
      deletedHabitIds: readStorage("deletedHabitIds", []),
      done,
      petSupplies: normalizePetSupplies(petSupplies),
      petSuppliesUpdatedAt: readStorage("petSuppliesUpdatedAt", 0),
      petRewardHistory: readStorage("petRewardHistory", {}),
      assets: normalizeSavedAssets(localStorage.getItem(key("assets"))),
      watchAssets: normalizeSavedAssets(localStorage.getItem(key("watchAssets")), ""),
      fundPortfolio: normalizeFundPortfolio(readStorage("fundPortfolio", [])),
      fundCodes: localStorage.getItem(key("fundCodes")) || "",
      indexTrackerItems: normalizeIndexTrackerItems(readStorage("indexTrackerItems", indexTrackerItems)),
      weatherCache: readStorage("weatherCache", null),
      marketCache: readStorage("marketCache", null),
    };
    const blob = new Blob([encodeMarkdownBackup(lines.join("\n"), payload)], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `qiyeworkbench-${todayKey()}.md`;
    anchor.click();
    URL.revokeObjectURL(url);
    setBackupStatus(`已导出 · ${nowText()}`);
  }

  async function applyTraktSync(payload, signal) {
    const cloudSession = currentSession.current;
    const assertAccount = () => {
      signal?.throwIfAborted();
      if (!cloudSession || cloudSession.user.id !== "personal-workbench" || currentSession.current !== cloudSession || activeAccountId() !== cloudSession.user.id) {
        throw new Error("登录状态已改变，请回到主账号重新同步。");
      }
    };
    assertAccount();
    const saved = await saveWatchCloudState(cloudSession, cloud => {
      assertAccount();
      const before = mergedWatchState(cloud);
      const snapshot = payload.sourceSnapshot;
      const options = {
        provider: snapshot?.provider,
        supportsRatings: snapshot?.supportsRatings !== false && snapshot?.provider !== "ducklog",
        ...(snapshot?.complete === true && snapshot.stable === true
          ? { complete: true, sourceAccountId: snapshot.accountId, snapshotAt: snapshot.snapshotAt } : {}),
      };
      const result = mergeWatchImport(before, payload, Date.now(), options);
      const items = { ...before, consultations: result.consultations, watchCheckins: result.watchCheckins };
      return { items, summary: result.summary };
    }, signal);
    assertAccount();
    const merged = { ...saved.items, summary: saved.summary };
    const contains = (stored, expected) => expected && typeof expected === "object"
      ? Object.entries(expected).every(([name, value]) => contains(stored?.[name], value))
      : stored === expected;
    const cloudSaveVerified = (verified) => {
      const titles = new Map((verified.consultations || []).map(item => [item.id, item]));
      const historyIds = new Map();
      for (const record of verified.watchCheckins || []) {
        for (const entry of record.traktHistory || []) {
          const id = `${entry.sourceAccountId || "legacy"}:${entry.id}`;
          if (!historyIds.has(id)) historyIds.set(id, []);
          historyIds.get(id).push({ record, entry });
        }
      }
      const titlesVerified = merged.consultations.every(item => {
        const stored = titles.get(item.id);
        if (!stored || !Object.entries(item.seasonProgress || {}).every(([season, episodes]) => episodes.every(episode => stored.seasonProgress?.[season]?.includes(episode)))) return false;
        const sourceRatingsSaved = ["traktRating", "traktRatedAt", "traktRatingApplied", "traktSeasonRatings", "traktSeasonRatingsApplied", "traktEpisodeRatings"]
          .every(name => item[name] == null || contains(stored[name], item[name]));
        // A later manual edit may change the displayed score or status while retaining the imported source.
        const displaySaved = itemUpdatedAt(stored) > itemUpdatedAt(item)
          || ["rating", "status", "seasonRatings"].every(name => item[name] == null || contains(stored[name], item[name]));
        return sourceRatingsSaved && displaySaved;
      });
      const historyVerified = merged.watchCheckins.every(record => (record.traktHistory || []).every(entry => {
        const copies = historyIds.get(`${entry.sourceAccountId || "legacy"}:${entry.id}`) || [];
        if (copies.length !== 1) return false;
        const saved = copies[0];
        return saved.record.consultationId === record.consultationId && saved.record.mode === record.mode
          && String(saved.record.season || "") === String(record.season || "") && contains(saved.entry, entry);
      }));
      return titlesVerified && historyVerified;
    };
    let verified;
    let verifiedSaved = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      assertAccount();
      verified = await loadCloudItems(cloudSession, { fresh: true, signal });
      assertAccount();
      if (cloudSaveVerified(verified)) {
        verifiedSaved = true;
        break;
      }
      if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 150 * (attempt + 1)));
    }
    if (!verifiedSaved) throw new Error("云端保存核对未完成，请重新同步；已有观看记录会自动去重。");
    const display = mergedWatchState(verified);
    assertAccount();
    const consultationCacheSaved = tryWriteStorage("consultations", display.consultations);
    const watchCacheSaved = tryWriteStorage("watchCheckins", display.watchCheckins);
    setConsultations(display.consultations);
    setWatchCheckins(display.watchCheckins);
    const localCacheSaved = consultationCacheSaved && watchCacheSaved;
    setSyncStatus(localCacheSaved
      ? `已同步 · ${nowText()}`
      : `已保存到云端；本机缓存写入失败，重新打开可从云端恢复 · ${nowText()}`);
    return { summary: merged.summary, localCacheSaved, unmapped: merged.watchCheckins.filter(record => record.mode === "trakt-unmapped").reduce((total, record) => total + (record.traktHistory || []).filter(event => event.sourceActive !== false && !event.excluded).length, 0) };
  }

  async function importBackup(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const payload = decodeMarkdownBackup(text);
      if (payload.source === "trakt") {
        if (!session || session.user.id !== "personal-workbench") throw new Error("请先登录主账号，再导入这份观影记录");
        setBackupStatus("正在备份原有观影数据并核对重复记录…");
        const cloud = await loadCloudItems(session);
        const before = {
          version: 1, exportedAt: new Date().toISOString(),
          consultations: mergeSyncedItems("consultations", consultations, cloud.consultations, cloud),
          watchCheckins: mergeSyncedItems("watchCheckins", watchCheckins, cloud.watchCheckins, cloud),
          deletedTmdbWatchlist: normalizeDeletedTmdbWatchlist([...readStorage("deletedTmdbWatchlist", []), ...(cloud.deletedTmdbWatchlist || [])]),
          "deletedIds:consultations": mergeDeletedIds("consultations", cloud), "deletedIds:watchCheckins": mergeDeletedIds("watchCheckins", cloud),
        };
        const backupUrl = URL.createObjectURL(new Blob([JSON.stringify(before)], { type: "application/json" }));
        const anchor = document.createElement("a");
        anchor.href = backupUrl;
        anchor.download = `qiyeworkbench-before-watch-${todayKey()}.json`;
        anchor.click();
        URL.revokeObjectURL(backupUrl);
        const applied = await applyTraktSync(payload);
        const tmdb = await exportTraktToTmdb({ onProgress: message => setBackupStatus(`观影记录已保存。${message}`) }).catch(() => null);
        if (currentSession.current !== session || activeAccountId() !== session.user.id) return;
        const exportMessage = tmdb?.exported ? `TMDB 已确认 ${tmdb.exported} 项` : tmdb?.ok ? "TMDB 已是最新" : "TMDB 本批次未确认";
        const result = applied.summary;
        setBackupStatus(`观影记录已保存，新增 ${result.addedTitles} 部、合并 ${result.matchedTitles} 部，新增 ${result.addedHistory} 次观看、跳过 ${result.matchedHistory} 次重复${result.skippedDeleted ? `，保留 ${result.skippedDeleted} 项删除状态` : ""}。${exportMessage}${tmdb?.ok ? "。" : "，可稍后重试。"}`);
        setSyncStatus(`已同步 · ${nowText()}`);
        return;
      }
      if (Array.isArray(payload.plans)) {
        setPlans(payload.plans);
        persist("plans", payload.plans);
      }
      if (Array.isArray(payload.notes)) {
        setNotes(payload.notes);
        persist("notes", payload.notes);
      }
      if (Array.isArray(payload.consultations)) {
        const nextConsultations = dedupeConsultations(payload.consultations);
        setConsultations(nextConsultations);
        persist("consultations", nextConsultations);
      }
      if (Array.isArray(payload.watchCheckins)) {
        setWatchCheckins(payload.watchCheckins);
        persist("watchCheckins", payload.watchCheckins);
      }
      if (Array.isArray(payload.cinemaTickets)) restoreCinemaTickets(payload.cinemaTickets);
      const nextAssetRecords = Array.isArray(payload.assetRecords) ? payload.assetRecords : (Array.isArray(payload.assets) ? payload.assets : null);
      if (nextAssetRecords) {
        setAssetItems(nextAssetRecords);
        persist("assetRecords", nextAssetRecords);
      }
      if (payload.assetOrder != null) {
        const nextAssetOrder = normalizeAssetOrder(payload.assetOrder);
        setAssetOrder(nextAssetOrder);
        persist("assetOrder", nextAssetOrder);
      }
      if (Array.isArray(payload.travelRecords)) {
        setTravelRecords(payload.travelRecords);
        persist("travelRecords", payload.travelRecords);
      }
      if (Array.isArray(payload.subscriptionRecords)) {
        setSubscriptionRecords(payload.subscriptionRecords);
        persist("subscriptionRecords", payload.subscriptionRecords);
      }
      if (Array.isArray(payload.dietRecords)) {
        setDietRecords(payload.dietRecords);
        persist("dietRecords", payload.dietRecords);
      }
      if (Array.isArray(payload.exerciseRecords)) {
        setExerciseRecords(payload.exerciseRecords);
        persist("exerciseRecords", payload.exerciseRecords);
      }
      if (Array.isArray(payload.weightRecords)) {
        setWeightRecords(payload.weightRecords);
        persist("weightRecords", payload.weightRecords);
      }
      if (Array.isArray(payload.anniversaries)) {
        const nextAnniversaries = activeAccountId() === "test-workbench"
          ? archive2026HolidayRecords(payload.anniversaries)
          : withDefaultChineseHolidays(payload.anniversaries, readDeletedIds("anniversaries"));
        setAnniversaries(nextAnniversaries);
        persist("anniversaries", nextAnniversaries);
      }
      if (Array.isArray(payload.lifeGoals)) {
        setLifeGoals(payload.lifeGoals);
        persist("lifeGoals", payload.lifeGoals);
      }
      if (Array.isArray(payload.bookShelf)) saveBookShelf(payload.bookShelf);
      if (Number(payload.waterTarget)) {
        setWaterTarget(Number(payload.waterTarget));
        persist("waterTarget", Number(payload.waterTarget));
      }
      if (Array.isArray(payload.habits)) {
        setHabits(payload.habits);
        persist("habits", payload.habits);
      }
      if (Array.isArray(payload.deletedHabitIds)) {
        persist("deletedHabitIds", payload.deletedHabitIds);
      }
      if (payload.done && typeof payload.done === "object") {
        setDone(payload.done);
        persist(`done:${todayKey()}`, payload.done);
      }
      if (payload.petSupplies && typeof payload.petSupplies === "object") {
        const nextPetSupplies = normalizePetSupplies(payload.petSupplies);
        setPetSupplies(nextPetSupplies);
        persist("petSupplies", nextPetSupplies);
      }
      if (payload.petSuppliesUpdatedAt != null) {
        persist("petSuppliesUpdatedAt", Number(payload.petSuppliesUpdatedAt) || Date.now());
      }
      if (payload.petRewardHistory && typeof payload.petRewardHistory === "object") {
        persist("petRewardHistory", payload.petRewardHistory);
      }
      if (typeof payload.assets === "string") {
        localStorage.removeItem(key("marketCache"));
        syncAssetsToCloud(payload.assets);
      }
      if (typeof payload.watchAssets === "string") {
        localStorage.removeItem(key("watchMarketCache"));
        syncAssetsToCloud(payload.watchAssets, "watchAssets");
      }
      if (Array.isArray(payload.fundPortfolio)) {
        const nextFundPortfolio = normalizeFundPortfolio(payload.fundPortfolio);
        writeStorage("fundPortfolio", nextFundPortfolio);
        const nextFundCodes = payload.fundCodes || nextFundPortfolio.map((item) => item.code).join(",");
        if (nextFundCodes) {
          localStorage.setItem(key("fundCodes"), nextFundCodes);
        } else {
          localStorage.removeItem(key("fundCodes"));
        }
        localStorage.removeItem(key("fundCache"));
      }
      if (Array.isArray(payload.indexTrackerItems)) {
        writeStorage("indexTrackerItems", normalizeIndexTrackerItems(payload.indexTrackerItems));
        localStorage.removeItem(key("indexTrackerCache"));
      }
      if (payload.weatherCache) writeStorage("weatherCache", payload.weatherCache);
      if (payload.marketCache) writeStorage("marketCache", payload.marketCache);
      if (typeof payload.assets === "string" || typeof payload.watchAssets === "string") window.dispatchEvent(new Event("stock-lists-changed"));
      setBackupStatus(`已恢复 · ${nowText()}`);
    } catch (error) {
      setBackupStatus(`恢复失败：${error.message || "文件格式不正确"}`);
    } finally {
      event.target.value = "";
    }
  }

  async function restoreAccount(signal) {
    setAccountState("checking");
    try {
      const response = await fetch("/api/access", { cache: "no-store", signal: AbortSignal.any([AbortSignal.timeout(15000), ...(signal ? [signal] : [])]) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "无法检查登录状态");
      if (signal?.aborted) return;
      setAccountUsername(data.username || "qiye");
      setAccountState("ready");
      localStorage.removeItem(key("accessUnlocked"));
      if (data.authenticated && data.user) {
        if (await switchAccount(data.user.id)) return;
        const restored = { user: data.user };
        setSession(restored);
        await syncFromCloud(restored);
      } else {
        setSession(null);
        setSyncStatus("本机记录已保留，登录后自动同步");
      }
    } catch (error) {
      if (signal?.aborted) return;
      setAccountState("error");
      setSyncStatus("暂时无法检查登录状态，请检查网络后重试。本机记录已保留。");
    }
  }

  async function login(credentials) {
    try {
      await cloudWriteQueue.catch(() => {});
      const response = await fetch("/api/access", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(credentials),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "登录失败，请重试");
      if (await switchAccount(data.user.id)) return true;
      const nextSession = { user: data.user };
      setAccountState("ready");
      setSession(nextSession);
      await syncFromCloud(nextSession);
      return true;
    } catch (error) {
      setSyncStatus(error.message || "登录失败，请重试");
      return false;
    }
  }

  async function logout() {
    try {
      await cloudWriteQueue.catch(() => {});
      const response = await fetch("/api/access/logout", { method: "POST" });
      if (!response.ok) throw new Error("退出失败，请重试");
      localStorage.removeItem(key("accessUnlocked"));
      setSession(null);
      setSyncStatus("已退出登录，本机记录保留");
    } catch (error) { setSyncStatus("退出登录失败，请检查网络后重试。"); }
  }

  async function switchAccount(id) {
    if (!selectAccountStorage(id)) return false;
    setStorageLoaded(false);
    setSession(null);
    setSyncStatus("正在切换独立工作台…");
    if (window.QiyeNative?.syncReminders) await window.QiyeNative.syncReminders([], id).catch(() => {});
    if (window.QiyeNative?.syncFundProfit) await window.QiyeNative.syncFundProfit({ funds: [], updatedAt: Date.now() }, id).catch(() => {});
    window.QiyeNative?.syncWidgets?.({ ...widgetSnapshot([], [], defaultWaterTarget, todayKey()), owner: id });
    window.location.reload();
    return true;
  }

  function cancelEditing() {
    setEditing(null);
  }

  const recentIdeas = notes.filter((note) => note.type === "idea" || note.tags?.includes("闪念")).slice(0, 3);
  const dateKey = visibleTodayKey(clock);
  const expiringSubscriptions = upcomingSubscriptions(subscriptionRecords, dateKey);
  const skillSummaries = [
    { id: "today", name: "今日速看", icon: "home", badge: "首页", summary: `打卡 ${stats.checkin}` },
    { id: "notes", name: "想法笔记", icon: "notes", badge: "笔记", summary: `${notes.length} 条记录` },
    { id: "consultations", name: "观影记录", icon: "chat", badge: "观影", summary: `${stats.consultations} 条` },
    { id: "market", name: "股市行情", icon: "trend", badge: "行情", summary: "金价、指数、自选股" },
    { id: "diet", name: "饮食记录", icon: "food", badge: "饮食", summary: `${dietRecords.filter((item) => item.date === widgetDate).length} 条` },
    { id: "news", name: "热榜时讯", icon: "news", badge: "热榜", summary: "微博B站抖音" },
    { id: "plans", name: "每日安排", icon: "checklist", badge: "安排", summary: `${pendingTodayPlans.length} 条待办` },
    { id: "assets", name: "资产记录", icon: "diamond", badge: "资产", summary: `¥${(assetItems || []).filter((item) => item.status === "服役中").reduce((s, i) => s + (Number(i.price) || 0), 0).toLocaleString()}` },
    { id: "ledger", name: "日常记账", icon: "wallet", badge: "收支", summary: `${visibleLedger.length} 笔记录` },
    { id: "exercise", name: "运动记录", icon: "exercise", badge: "运动", summary: `${exerciseRecords.filter((item) => item.date === widgetDate).length} 条` },
    { id: "life", name: "星光计划", icon: "life", badge: "目标", summary: `${lifeGoals.length} 个目标` },
    { id: "bookShelf", name: "七夜书屋", icon: "books", badge: "书架", summary: `${bookShelf.length} 本藏书` },
    { id: "settings", name: "数据设置", icon: "settings", badge: "备份", summary: session ? "云同步在线" : "本地模式" },
  ];
  const NoteField = androidApp ? "textarea" : "input";
  const quickRecorder = <VoiceQuickRecord standalone={androidApp} session={session} onPrepare={prepareQuickRecords} onSave={saveQuickRecords} onUndo={undoQuickRecords} onOpen={openQuickRecord} onSettings={() => switchPage("settings")} saved={quickSaved} onSaved={setQuickSaved} />;
  const noteEditor = <NoteForm key={editing?.kind === "note" ? editing.item.id : "new"} editing={editing} onSave={(note) => { saveNote(note); setNoteEditStatus(editing?.kind === "note" ? "修改已保存" : ""); setEditing(null); }} onCancel={() => setEditing(null)} />;
  function openTodayTasks() { setArrangementView("tasks"); switchPage("plans"); }
  const todayTasksPanel = <section className="panel today-task-panel">
    <div className="panel-head"><h2>今日任务</h2>{androidApp ? <button className="chip-button" type="button" onClick={openTodayTasks}>全部安排</button> : <span className="tag">{dateKey}</span>}</div>
    <div className="record-list">
      {planError && <p role="alert">{planError}</p>}
      {completedPlan && <div className="today-task-row" role="status">
        <span>已完成 · {completedPlan.title}</span>
        <button type="button" className="chip-button" onClick={() => { if (togglePlan(completedPlan.id, lastCompletedPlan.status)) setLastCompletedPlan(null); }}>撤销</button>
      </div>}
      {todayPlans.length === 0 && !completedPlan && <p className="empty">今天没有未完成计划。</p>}
      {todayPlans.map((plan) => androidApp ? (
        <div className="today-task-row" key={plan.id}>
          <button className="today-task-title" type="button" onClick={openTodayTasks}>
            <strong>{plan.title}</strong>
            {plan.reminderAt && <small>提醒 · {plan.reminderAt.replace("T", " ")}</small>}
          </button>
          <button type="button" className="chip-button" aria-label={`完成任务：${plan.title}`} onClick={() => { if (togglePlan(plan.id)) setLastCompletedPlan(plan); }}>完成</button>
        </div>
      ) : (
        <button className="timeline-row" type="button" key={plan.id} onClick={openTodayTasks}>
          <span>{plan.priority}</span><strong>{plan.title}</strong><small>{plan.status}</small>
        </button>
      ))}
    </div>
  </section>;
  const todayStatsPanel = <section className="stats-grid">
    <StatButton label="想法笔记" value={`${notes.length} 条`} onClick={() => switchPage("notes")} />
    <StatButton label="计划安排" value={`${stats.pendingTasks} 条`} onClick={openTodayTasks} />
    <StatButton label="饮食记录" value={`${stats.dietToday} 条`} onClick={() => switchPage("diet")} />
    <StatButton label="观影记录" value={`${stats.consultations} 条`} onClick={() => switchPage("consultations")} />
  </section>;
  const todayOverviewStrip = <section className="dashboard-strip" aria-label="今日概览">
    <div className="dashboard-tile">
      <span>打卡任务</span>
      <strong>{stats.checkin}</strong>
      <small>已完成 / 总数</small>
    </div>
    <div className="dashboard-tile">
      <span>今日饮食</span>
      <strong>{stats.dietToday}</strong>
      <small>饮食与饮水记录</small>
    </div>
  </section>;

  return (
    <main ref={shellRef} className={`phone-shell ios18-shell visual-aligned glass-workbench app-motion ${androidApp ? "android-app-shell" : ""} ${displayMode === "desktop" ? "desktop-shell desktop-redesign" : "mobile-shell"} ${menuOpen ? "menu-open" : ""} page-${activePage} pony-theme-${ponyTheme}`}>
      <div className="phone-status">
        <button className="menu-toggle" type="button" aria-label="打开菜单" onClick={() => setMenuOpen(true)}>☰</button>
        <strong>{androidApp ? "七夜online" : <ClockText />}</strong>
        <button className="account-status-link" type="button" onClick={() => switchPage("settings")} aria-label="打开账号设置">{session ? syncStatus.includes("失败") ? "同步失败" : syncStatus.startsWith("正在") ? "同步中" : "已登录" : accountState === "checking" ? "检查登录" : "未登录"}</button>
      </div>
      <section className="app-body">
        <nav className="side-nav" aria-label="工作台导航" inert={androidApp ? true : undefined}>
          <button className="profile-button" type="button" onClick={() => { setMenuOpen(false); setOverviewOpen(true); }} aria-label="打开技能总览">
            <span className="avatar-mark"><CultivationAvatar /></span>
            <strong>七夜online</strong>
          </button>
          <div className="side-nav-list">
            <span className="nav-section-label">工作台</span>
            {pages.filter((page) => ["today", "plans", "market", "consultations", "news"].includes(page.id)).map((page) => (
              <button className={`nav-item ${activePage === page.id ? "active" : ""}`} aria-current={activePage === page.id ? "page" : undefined} type="button" key={page.id} onClick={() => switchPage(page.id)}>
                <span className="nav-symbol"><CrewNavIcon name={page.icon} /></span>
                <small>{page.name}</small>
              </button>
            ))}
            <span className="nav-section-label">记录</span>
            {pages.filter((page) => ["notes", "diet", "assets", "ledger", "exercise", "life", "bookShelf"].includes(page.id)).map((page) => (
              <button className={`nav-item ${activePage === page.id ? "active" : ""}`} aria-current={activePage === page.id ? "page" : undefined} type="button" key={page.id} onClick={() => switchPage(page.id)}>
                <span className="nav-symbol"><CrewNavIcon name={page.icon} /></span>
                <small>{page.name}</small>
              </button>
            ))}
          </div>
          <div className="side-nav-bottom">
            <button className={`nav-item settings-nav-item ${activePage === "settings" ? "active" : ""}`} aria-current={activePage === "settings" ? "page" : undefined} type="button" onClick={() => switchPage("settings")}>
              <span className="nav-symbol"><CrewNavIcon name="settings" /></span>
              <small>设置</small>
            </button>
          </div>
        </nav>

        <section className={!androidApp && activePage === "consultations" && consultationView === "cinema" ? "work-area cinema-view" : "work-area"}>
          {activePage !== "today" && (
            <>
              {!["bookShelf", "ledger"].includes(activePage) && <div className="day-line"><span>📅</span><strong>{dateKey}（今天）</strong></div>}

              <header className="module-head">
                <div className="module-title-row">
                  <span className="module-icon"><CrewNavIcon name={pages.find((page) => page.id === activePage)?.icon || "spark"} /></span>
                  <div>
                    <h1>{pageNames[activePage]}</h1>
                    <p>{pageDescriptions[activePage]}</p>
                  </div>
                  {androidApp && activePage === "settings" && <button className="chip-button settings-update-link" type="button" onClick={() => document.getElementById("app-update")?.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" })}>应用更新<SelectChevron /></button>}
                  {!androidApp && <button className="date-pill" type="button" onClick={toggleDisplayMode}>{displayMode === "desktop" ? "切回手机端" : "切到网页端"}</button>}
                </div>
                {activePage === "consultations" ? (
                  androidApp ? <CategoryRail items={watchTabs} selected={consultationView} onSelect={setConsultationView} panelId="watch-content" label="观影内容切换" /> :
                  <div className="module-tabs consultation-tabs" role="group" aria-label="观影内容切换">
                    {watchTabs.map(({ id, label }) => (
                      <button key={id} type="button" className={consultationView === id ? "active" : ""} aria-pressed={consultationView === id} onClick={() => setConsultationView(id)}>{label}</button>
                    ))}
                  </div>
                ) : activePage === "market" ? (
                  <div className="module-tabs market-tabs" aria-label="行情内容切换">
                    <button className={marketView === "stocks" ? "active" : ""} type="button" onClick={() => setMarketView("stocks")}>股市</button>
                    <button className={marketView === "funds" ? "active" : ""} type="button" onClick={() => setMarketView("funds")}>基金</button>
                    <button className={marketView === "indexes" ? "active" : ""} type="button" onClick={() => setMarketView("indexes")}>指数追踪</button>
                  </div>
                ) : activePage === "plans" ? (
                  <div className="module-tabs arrangement-tabs" role="group" aria-label="每日安排子栏目">
                    {[{ id: "habits", label: "习惯打卡" }, { id: "tasks", label: "计划安排" }, { id: "anniversaries", label: "岁时纪往" }].map((tab) => (
                      <button key={tab.id} className={arrangementView === tab.id ? "active" : ""} type="button" aria-pressed={arrangementView === tab.id} onClick={() => setArrangementView(tab.id)}>{tab.label}</button>
                    ))}
                  </div>
                ) : activePage === "diet" ? (
                  <div className="module-tabs diet-section-tabs" role="group" aria-label="饮食记录子栏目">
                    {[{ id: "water", label: "喝水打卡" }, { id: "calories", label: "热量统计" }].map((tab) => (
                      <button key={tab.id} className={dietView === tab.id ? "active" : ""} type="button" aria-pressed={dietView === tab.id} onClick={() => setDietView(tab.id)}>{tab.label}</button>
                    ))}
                  </div>
                ) : activePage === "exercise" ? (
                  <div className="module-tabs exercise-section-tabs" role="group" aria-label="运动记录子栏目">
                    {[{ id: "weight", label: "体重记录" }, { id: "exercise", label: "运动记录" }].map((tab) => (
                      <button key={tab.id} className={exerciseView === tab.id ? "active" : ""} type="button" aria-pressed={exerciseView === tab.id} onClick={() => setExerciseView(tab.id)}>{tab.label}</button>
                    ))}
                  </div>
                ) : androidApp || ["notes", "assets", "ledger", "settings", "record", "bookShelf"].includes(activePage) ? null : (
                  <div className="module-tabs" aria-label="内容切换">
                    <button className="active" type="button">{activePage === "life" ? "目标清单" : "今日内容"}</button>
                  </div>
                )}
              </header>
            </>
          )}

        <section className="content" {...(androidApp && activePage === "consultations" ? { role: "tabpanel", id: "watch-content", "aria-labelledby": "watch-content-" + consultationView, tabIndex: 0 } : {})}>
          {activePage === "today" && !androidApp && (
            <header className="ios-page-intro">
              <div>
                <span className="ios-eyebrow">{dateKey}</span>
                <h1>今天</h1>
                <p>把重要的事，放在眼前。</p>
              </div>
              <button className="ios-intro-action" type="button" onClick={() => setOverviewOpen(true)} aria-label="打开工作台总览">总览</button>
            </header>
          )}
          {activePage === "today" && (
            <>
              <TodayTimePanel onOverview={androidApp ? () => setOverviewOpen(true) : null} />
              <DailyQuoteCard />
              {androidApp && <NativeNotificationPanel compact onSettings={() => switchPage("settings")} />}
              <WeatherCard compact clock={clock} phoneApp={androidApp} />
              {!androidApp && quickRecorder}
              <section className="panel quick-note-panel" aria-label="随手记想法">
                <div className={androidApp ? "quick-note-head" : "panel-head"}>
                  <h2>{androidApp ? <>
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M12 4H6a3 3 0 0 0-3 3v11a3 3 0 0 0 3 3h11a3 3 0 0 0 3-3v-6M17.6 3.4a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4z" />
                    </svg>随手记
                  </> : "随手记想法"}</h2>
                  <button className={androidApp ? "quick-note-link" : "chip-button"} type="button" onClick={() => switchPage("notes")}>
                    全部笔记{(!androidApp || notes.length > 0) && ` · ${notes.length}`}{androidApp && <SelectChevron />}
                  </button>
                </div>
                <form className={androidApp ? "quick-note-compose" : "quick-note-bar"} onSubmit={addQuickNote}>
                  <NoteField name="note" rows={androidApp ? 1 : undefined} placeholder={androidApp ? "写下此刻的想法…" : "有什么想法？回车保存"} aria-label="闪念笔记" aria-describedby="quick-note-status" autoComplete="off"
                    onInput={(event) => { setQuickNoteStatus(""); setQuickNoteReady(Boolean(event.currentTarget.value.trim())); }}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter") return;
                      if (event.nativeEvent.isComposing || event.keyCode === 229) { event.preventDefault(); return; }
                      if (androidApp && !event.shiftKey) { event.preventDefault(); event.currentTarget.form.requestSubmit(); }
                    }} />
                  <button type="submit" aria-label="保存闪念笔记" disabled={androidApp && !quickNoteReady}>
                    {androidApp && quickNoteSaved ? <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m5 12 4.5 4.5L19 7" /></svg> : "保存"}
                  </button>
                </form>
                <p className={`quick-note-status${quickNoteSaved ? " saved" : ""}`} id="quick-note-status" role="status">{quickNoteStatus || (!androidApp && "想法收在这里，也可以到「想法笔记」搜索和编辑。")}</p>
                {recentIdeas.length > 0 && <details className="quick-note-disclosure"><summary><span>最近想法</span><span className="quick-note-expand">展开</span><span className="quick-note-collapse">收起</span><SelectChevron /></summary><div className="quick-note-recent" aria-label="最近想法">{recentIdeas.map((note) => <button type="button" key={note.id} onClick={() => editNote(note)}><span>{note.title}</span><small>{note.date}</small></button>)}</div></details>}
              </section>
              <PetCompanionCard supplies={petSupplies} action={petAction} onUse={usePetSupply} onRest={(text) => setPetAction((current) => current.startedAt === petAction.startedAt && current.type === petAction.type ? { type: "idle", text: text || "等你来陪我玩。" } : current)} />
              {!androidApp && todayOverviewStrip}
              <section className="panel today-subscriptions">
                <div className="panel-head"><div><h2>订阅与话费提醒</h2><p>未来 30 天到期或需充值</p></div><button className="chip-button" type="button" onClick={() => { setAssetSection("subscriptions"); switchPage("assets"); }}>管理订阅</button></div>
                {expiringSubscriptions.length === 0 ? <p className="empty">未来 30 天暂无到期订阅或需充值的话费。</p> : <div className="subscription-expiry-list">{expiringSubscriptions.map((item) => <button className="subscription-expiry-row" type="button" key={item.id} onClick={() => { setAssetSection("subscriptions"); switchPage("assets"); }}><AssetIcon name={item.icon || "thiings-subscribe:credit-card"} size={36} /><span><strong>{item.title}</strong><small>{item.endDate} {item.purchaseType === "手机话费" ? "扣费前充值" : "到期"}{item.billingCycle ? ` · ${item.billingCycle}` : ""}</small></span><b className={item.daysRemaining <= 7 ? "urgent" : ""}>{item.purchaseType === "手机话费" && item.daysRemaining <= 0 ? "需充值" : item.daysRemaining === 0 ? "今天到期" : `剩 ${item.daysRemaining} 天`}</b></button>)}</div>}
              </section>
              {!androidApp && todayStatsPanel}
              {todayTasksPanel}
              <MarketBoard compact onAssetsChange={syncAssetsToCloud} />
              <section className="panel">
                <div className="panel-head"><h2>最近观看</h2><span className="tag">近 7 天</span></div>
                <div className="timeline">
                  {recentWatched.length === 0 && <p className="empty">最近 7 天还没有观看记录。</p>}
                  {recentWatched.slice(0, 3).map((record) => (
                    <button className="timeline-row" type="button" key={record.id} onClick={() => switchPage("consultations", "recent")}>
                      <span>{record.type}</span><strong>{record.title}</strong><small>{record.date}</small>
                    </button>
                  ))}
                </div>
              </section>
            </>
          )}


          {activePage === "life" && (
            <LifeListBoard
              goals={lifeGoals}
              onAddGoal={addLifeGoal}
              onDeleteGoal={deleteLifeGoal}
              onAddItem={addLifeItem}
              onToggleItem={toggleLifeItem}
              onDeleteItem={deleteLifeItem}
              onUpdateItem={updateLifeItem}
            />
          )}

          {activePage === "record" && androidApp && <div className="record-page">{quickRecorder}</div>}

          {activePage === 'notes' && (
            <>
              {editing?.kind === "note" && noteEditor}
              {noteEditStatus && <p className="note-save-status saved" role="status">{noteEditStatus}</p>}
              <NoteList notes={notes} onDelete={deleteNote} onEdit={editNote} onNew={() => { setEditing(null); requestAnimationFrame(() => { const editor = document.getElementById("note-editor"); editor?.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); editor?.querySelector('[name="title"]')?.focus({ preventScroll: true }); }); }} />
              {editing?.kind !== "note" && noteEditor}
            </>
          )}

          {activePage === "bookShelf" && <BookShelf items={bookShelf} onSave={saveBookShelf} onDelete={deleteBookFromShelf} accountKey={activeAccountId()} />}

          {activePage === "plans" && arrangementView === "tasks" && planError && <p role="alert">{planError}</p>}
          {activePage === "plans" && (
            <DailyArrangement
              view={arrangementView}
              habits={habits}
              done={done}
              tasks={plans}
              anniversaries={anniversaries}
              onAddHabit={addHabit}
              onToggleHabit={toggleHabit}
              onDeleteHabit={deleteHabit}
              onAddTask={addTask}
              onToggleTask={togglePlan}
              onDeleteTask={deletePlan}
              onAddAnniversary={addAnniversary}
              onSaveAnniversary={addAnniversary}
              onDeleteAnniversary={deleteAnniversary}
              onRestoreAnniversary={restoreAnniversary}
              onRestoreDefaultHolidays={restoreDefaultHolidays}
              onUpdateAnniversaryIcon={updateAnniversaryIcon}
            />
          )}

          {activePage === "consultations" && (
            consultationView === "cinema" ? (
              <CinemaTicketHall
                tickets={visibleCinemaTickets}
                movieItems={visibleConsultations}
                today={todayKey()}
                onSearchTmdb={fetchTmdbResults}
                onSave={saveCinemaTicket}
                onDelete={deleteCinemaTicket}
              />
            ) : (
              <WatchSchedule
                items={visibleConsultations}
                compact={displayMode === "mobile"}
                activeView={consultationView}
                tmdbResults={tmdbResults}
                tmdbStatus={tmdbStatus}
                tmdbSections={tmdbSections}
                tmdbRecommendationStatus={tmdbRecommendationStatus}
                animeRecommendationInfo={animeRecommendationInfo}
                onSearchTmdb={searchTmdb}
                onImportTmdb={importTmdb}
                onLoadRecommendations={loadTmdbRecommendations}
                onSyncTmdbWatchlist={syncTmdbWatchlist}
                onRefreshTmdbTracked={refreshTmdbTrackedItems}
                watchCheckins={visibleWatchCheckins}
                recentWatched={recentWatched}
                onDeleteItem={deleteConsultation}
                onWatchCheckin={checkinWatchItem}
                onSyncTmdbRating={syncTmdbRating}
                onRemoveCheckin={deleteWatchCheckin}
                onRefreshWatchCheckins={refreshWatchCheckinsFromCloud}
                syncStatus={syncStatus}
              />
            )
          )}

          {activePage === "ledger" && <Ledger widgetView={ledgerView} records={visibleLedger} today={widgetDate} draft={ledgerDraft} setDraft={setLedgerDraft} onSave={saveLedgerEntry} onImport={importLedgerEntries} accountKey={activeAccountId()} />}

          {activePage === "assets" && (
            <section className="asset-workspace">
              <div className="asset-section-tabs" aria-label="资产内容切换">
                <button className={assetSection === "assets" ? "active" : ""} type="button" onClick={() => setAssetSection("assets")}>我的资产</button>
                <button className={assetSection === "subscriptions" ? "active" : ""} type="button" onClick={() => setAssetSection("subscriptions")}>我的订阅</button>
                <button className={assetSection === "travel" ? "active" : ""} type="button" onClick={() => setAssetSection("travel")}>旅游记录</button>
              </div>
              {assetSection === "assets" ? (
                <>
                  <div className="asset-status-tabs" role="group" aria-label="资产状态切换">
                    {["服役中", "退役", "已出售"].map((status) => (
                      <button className={assetView === status ? "active" : ""} aria-pressed={assetView === status} type="button" key={status} onClick={() => setAssetView(status)}>{status}</button>
                    ))}
                  </div>
                  <AssetBoard androidApp={androidApp} key={assetView} items={assetItems} order={assetOrder.ids} status={assetView} onAdd={addAsset} onUpdate={updateAsset} onDelete={deleteAsset} onReorder={reorderAssets} />
                </>
              ) : assetSection === "travel" ? (
                <TravelBoard items={travelRecords} onAdd={addTravel} onUpdate={updateTravel} onDelete={deleteTravel} />
              ) : (
                <SubscriptionBoard androidApp={androidApp} items={subscriptionRecords} onAdd={addSubscription} onUpdate={updateSubscription} onDelete={deleteSubscription} />
              )}
            </section>
          )}

          {activePage === "market" && (
            marketView === "indexes" ? <IndexTrackerBoard onItemsChange={syncIndexItemsToCloud} /> : marketView === "funds" ? <FundBoard onPortfolioChange={(next) => { syncFundPortfolioToCloud(next); setFundSnapshotRevision(value => value + 1); }} /> : <MarketBoard onAssetsChange={syncAssetsToCloud} />
          )}

          {activePage === "diet" && (
            <DietTracker view={dietView} records={dietRecords} waterTarget={waterTarget} onAddWater={addWater} onAddMeal={addMeal} onDelete={deleteDietRecord} onSaveTarget={saveWaterTarget} />
          )}

          {activePage === "exercise" && (
            <ExerciseTracker view={exerciseView} records={exerciseRecords} weightRecords={weightRecords} onAdd={addExercise} onDelete={deleteExerciseRecord} onAddWeight={addWeight} onDeleteWeight={deleteWeightRecord} today={widgetDate} />
          )}

          {activePage === "news" && <NewsBoard androidApp={androidApp} />}

          {activePage === "settings" && <AccountPanel session={session} username={accountUsername} accountState={accountState} status={syncStatus} onLogin={login} onLogout={logout} onSync={() => syncAll()} onRetry={() => restoreAccount()} />}
          <div hidden={activePage !== "settings"}>
            <TraktConnectionPanel session={session} androidApp={androidApp} consultations={consultations} watchCheckins={watchCheckins} onApply={applyTraktSync} onExport={exportTraktToTmdb} />
          </div>
          {activePage === "settings" && (
            <>
              <PushSettings androidApp={androidApp} session={session} />
              {androidApp && <AppUpdatePanel />}
              <section className="panel backup-panel" aria-label="备份与恢复">
                <div className="panel-head">
                  <div>
                    <h2>备份与恢复</h2>
                    <p role="status">{backupStatus}</p>
                  </div>
                </div>
                <div className="backup-actions">
                  <button className="backup-export" type="button" onClick={exportMarkdown}>导出 Markdown</button>
                  <label className="backup-import">
                    <span>导入备份 / 观影记录</span>
                    <input type="file" aria-label="导入备份 / 观影记录" aria-describedby="backup-description" accept=".md,.markdown,.json,text/markdown,text/plain,application/json" onChange={importBackup} />
                  </label>
                </div>
                <p className="backup-description" id="backup-description">支持 Markdown、JSON 备份及已转换的 Trakt JSON。观影记录导入会先备份，再合并；其他备份用于恢复。备份不含本机账单和凭证。文件包含私人记录，请勿公开分享。</p>
              </section>
              <PonyThemePanel value={ponyTheme} onChange={changePonyTheme} />
            </>
          )}
        </section>

        </section>
        <DesktopContextRail
          activePage={activePage}
          displayMode={displayMode}
          ponyTheme={ponyTheme}
          session={session}
          stats={stats}
          skills={skillSummaries}
          onSelect={switchPage}
          onToggleDisplayMode={toggleDisplayMode}
          onChangeTheme={changePonyTheme}
        />
      </section>
      <nav className="bottom-nav" aria-label={androidApp ? "手机主要导航" : "主要导航，可左右滑动"} ref={bottomNavRef}>
        {androidApp && <span className="bottom-nav-indicator" aria-hidden="true" style={{ "--nav-index": activePage === "today" ? 0 : activePage === "plans" ? 1 : activePage === "record" ? 2 : activePage === "market" ? 3 : 4 }} />}
        {(androidApp ? [
          { id: "today", label: "首页", icon: "home" },
          { id: "plans", label: "安排", icon: "checklist" },
          { id: "record", label: "快捷记录", icon: "note" },
          { id: "market", label: "股市", icon: "trend" },
          { id: "more", label: "更多", icon: "settings" },
        ] : [
          { id: "today", label: "今日速看", icon: "home" },
          { id: "notes", label: "想法笔记", icon: "notes" },
          { id: "plans", label: "每日安排", icon: "checklist" },
          { id: "market", label: "股市行情", icon: "trend" },
          { id: "consultations", label: "观影记录", icon: "chat" },
          { id: "diet", label: "饮食记录", icon: "food" },
          { id: "assets", label: "资产记录", icon: "diamond" },
          { id: "ledger", label: "日常记账", icon: "wallet" },
          { id: "exercise", label: "运动记录", icon: "exercise" },
          { id: "news", label: "热榜时讯", icon: "news" },
          { id: "life", label: "星光计划", icon: "life" },
          { id: "bookShelf", label: "七夜书屋", icon: "books" },
          { id: "settings", label: "设置", icon: "settings" },
        ]).map((item) => (
          <button
            className={`bottom-nav-item ${item.id === activePage || (androidApp && item.id === "more" && !["today", "plans", "record", "market"].includes(activePage)) ? "active" : ""}`}
            type="button"
            key={item.id}
            onClick={() => item.id === "more" ? setMenuOpen(true) : switchPage(item.id)}
            aria-label={item.label}
            aria-current={item.id === activePage || (androidApp && item.id === "more" && !["today", "plans", "record", "market"].includes(activePage)) ? "page" : undefined}
            aria-haspopup={item.id === "more" ? "dialog" : undefined}
            aria-expanded={item.id === "more" ? menuOpen : undefined}
          >
            <span><CrewNavIcon name={item.icon} /></span>
            <small>{item.label}</small>
          </button>
        ))}
      </nav>
      {menuOpen && <MobileNavigation pages={pages} activePage={activePage} onClose={() => setMenuOpen(false)} onSelect={switchPage} renderIcon={(name) => <CrewNavIcon name={name} />} />}
      <SkillOverview
        open={overviewOpen}
        skills={skillSummaries}
        activePage={activePage}
        stats={stats}
        session={session}
        onClose={() => setOverviewOpen(false)}
        onSelect={switchPage}
      />
    </main>
  );
}
