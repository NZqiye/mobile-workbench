const test = require('node:test');
const assert = require('node:assert/strict');

test('seeded 2026 holiday records archive without changing restored or personal dates', async () => {
  const { archive2026HolidayRecords, isAnniversaryArchived } = await import('../lib/anniversary-archive.js');
  const restored = { id: 'holiday-2026-labor-day', archived: false };
  const records = [{ id: 'holiday-2026-new-year' }, restored, { id: 'my-festival', title: '家庭节日' }];
  const archived = archive2026HolidayRecords(records);
  assert.equal(archived[0].archived, true);
  assert.equal(isAnniversaryArchived(archived[0]), true);
  assert.equal(isAnniversaryArchived(restored), false);
  assert.equal(isAnniversaryArchived(archived[2]), false);
  assert.strictEqual(archive2026HolidayRecords(archived), archived);
});

test('default Chinese holidays include visible 2027 records and preserve archive and deletion state', async () => {
  const { withDefaultChineseHolidays } = await import('../lib/china-holidays.js');
  const records = withDefaultChineseHolidays([{ id: 'personal-date', title: '个人日子' }]);
  const holidays2026 = records.filter(item => item.id.startsWith('holiday-2026-'));
  const holidays2027 = records.filter(item => item.id.startsWith('holiday-2027-'));
  assert.equal(holidays2026.length, 7);
  assert.ok(holidays2026.every(item => item.archived === true));
  assert.equal(holidays2027.length, 7);
  assert.ok(holidays2027.every(item => item.archived !== true));
  assert.deepEqual(holidays2027.map(({ id, date }) => [id, date]), [
    ['holiday-2027-new-year', '2027-01-01'],
    ['holiday-2027-spring-festival', '2027-02-05'],
    ['holiday-2027-qingming', '2027-04-03'],
    ['holiday-2027-labor-day', '2027-05-01'],
    ['holiday-2027-dragon-boat', '2027-06-09'],
    ['holiday-2027-mid-autumn', '2027-09-15'],
    ['holiday-2027-national-day', '2027-10-01'],
  ]);
  assert.equal(records.some(item => item.id === 'personal-date'), true);
  assert.equal(withDefaultChineseHolidays([], ['holiday-2027-new-year']).some(item => item.id === 'holiday-2027-new-year'), false);
  assert.equal(withDefaultChineseHolidays([{ id: 'holiday-2026-labor-day', archived: false }]).find(item => item.id === 'holiday-2026-labor-day').archived, false);
});

test('restoring default Chinese holidays clears only built-in holiday deletion markers', async () => {
  const { restoreDefaultChineseHolidays } = await import('../lib/china-holidays.js');
  const personal = { id: 'personal-date', title: '个人日子' };
  const result = restoreDefaultChineseHolidays([personal], ['holiday-2027-national-day', 'personal-date']);
  assert.deepEqual(result.deletedIds, ['personal-date']);
  assert.equal(result.items.some(item => item.id === 'holiday-2027-national-day'), true);
  assert.equal(result.items.find(item => item.id === 'personal-date'), personal);
});

test('solar anniversaries repeat across year boundaries while countdowns and dated holidays stay fixed', async () => {
  const { anniversaryDates, isOfficialHolidayRecord } = await import('../lib/anniversary-dates.js');
  assert.deepEqual(anniversaryDates({ date: '2000-01-01', type: 'birthday' }, '2026-12-31'), ['2027-01-01', '2028-01-01', '2029-01-01']);
  assert.deepEqual(anniversaryDates({ date: '2026-12-01', type: 'countdown' }, '2027-01-01'), ['2026-12-01']);
  assert.deepEqual(anniversaryDates({ id: 'holiday-2026-x', date: '2026-12-01' }, '2027-01-01'), ['2026-12-01']);
  assert.equal(isOfficialHolidayRecord({ id: 'holiday-2027-new-year' }), true);
  assert.equal(isOfficialHolidayRecord({ id: 'my-festival', type: 'festival' }), false);
  for (const date of ['bad', '2026-02-30', '2026-13-01']) assert.deepEqual(anniversaryDates({ date }, '2026-11-26'), []);
});

test('recurring anniversaries support weekly, monthly and quarterly cycles', async () => {
  const { anniversaryDates } = await import('../lib/anniversary-dates.js');
  assert.deepEqual(anniversaryDates({ date: '2026-11-02', repeat: 'weekly' }, '2026-11-04'), ['2026-11-09', '2026-11-16', '2026-11-23']);
  assert.deepEqual(anniversaryDates({ date: '2026-01-31', repeat: 'monthly' }, '2026-02-01'), ['2026-02-28', '2026-03-31', '2026-04-30']);
  assert.deepEqual(anniversaryDates({ date: '2026-01-15', repeat: 'quarterly' }, '2026-02-01'), ['2026-04-15', '2026-07-15', '2026-10-15']);
  assert.deepEqual(anniversaryDates({ type: 'recurring', date: '2026-11-02' }, '2026-11-02'), ['2026-11-02', '2026-12-02', '2027-01-02']);
  assert.deepEqual(anniversaryDates({ type: 'recurring', repeat: 'monthly', date: '2026-11-01' }, '2026-11-02'), ['2026-12-01', '2027-01-01', '2027-02-01']);
  assert.deepEqual(anniversaryDates({ type: 'recurring', repeat: 'quarterly', date: '2026-01-15' }, '2026-04-15'), ['2026-04-15', '2026-07-15', '2026-10-15']);
});

test('payday reminders advance from known holidays and weekends', async () => {
  const { anniversaryDates, isPaydayAnniversary } = await import('../lib/anniversary-dates.js');
  assert.equal(isPaydayAnniversary({ title: '工资', repeat: 'monthly' }), true);
  assert.deepEqual(anniversaryDates({ title: '发薪日', type: 'recurring', repeat: 'monthly', date: '2026-04-05' }, '2026-04-01'), ['2026-04-03', '2026-04-30', '2026-06-05']);
  assert.deepEqual(anniversaryDates({ title: '发薪日', type: 'recurring', repeat: 'monthly', date: '2026-11-05' }, '2026-11-06'), ['2026-12-04', '2027-01-05', '2027-02-04']);
  assert.deepEqual(anniversaryDates({ title: '工资', type: 'recurring', repeat: 'monthly', date: '2026-07-05' }, '2026-07-01'), ['2026-07-03', '2026-08-05', '2026-09-04']);
  assert.deepEqual(anniversaryDates({ title: '每月提醒', type: 'recurring', repeat: 'monthly', date: '2026-04-05' }, '2026-04-01'), ['2026-04-05', '2026-05-05', '2026-06-05']);
  assert.deepEqual(anniversaryDates({ title: '每月提醒', type: 'recurring', repeat: 'monthly', holidayAdvance: 'before-workday', date: '2026-04-05' }, '2026-04-01'), ['2026-04-03', '2026-04-30', '2026-06-05']);
  assert.deepEqual(anniversaryDates({ title: '工资', type: 'recurring', repeat: 'monthly', holidayAdvance: 'none', date: '2026-04-05' }, '2026-04-01'), ['2026-04-05', '2026-05-05', '2026-06-05']);
});

test('workday adjustment honors makeup workdays supplied by a yearly calendar', async () => {
  const { adjustToPreviousWorkday, isChinaWorkday } = await import('../lib/china-workdays.js');
  const calendar = { holidayDates: new Set(['2026-05-01', '2026-05-02', '2026-05-03', '2026-05-04', '2026-05-05']), makeupWorkdays: new Set(['2026-05-09']) };
  assert.equal(isChinaWorkday('2026-05-09', calendar), true);
  assert.equal(adjustToPreviousWorkday('2026-05-09', calendar), '2026-05-09');
  assert.equal(adjustToPreviousWorkday('2026-05-05', calendar), '2026-04-30');
});

test('built-in 2026 and 2027 calendars include official holidays and makeup workdays', async () => {
  const { chinaWorkdayCalendar, isChinaWorkday } = await import('../lib/china-workdays.js');
  const calendar2026 = chinaWorkdayCalendar(2026);
  const calendar2027 = chinaWorkdayCalendar(2027);
  assert.deepEqual([...calendar2026.makeupWorkdays].sort(), ['2026-01-04', '2026-02-14', '2026-02-28', '2026-05-09', '2026-09-20', '2026-10-10']);
  assert.deepEqual([...calendar2027.makeupWorkdays].sort(), ['2027-01-31', '2027-02-14', '2027-05-08', '2027-09-26', '2027-10-09']);
  for (const date of ['2026-10-01', '2026-10-07', '2027-01-01', '2027-02-05', '2027-02-13', '2027-04-03', '2027-05-05', '2027-06-09', '2027-09-15', '2027-10-07']) {
    assert.equal(isChinaWorkday(date), false, `${date} should be a holiday`);
  }
  for (const date of [...calendar2026.makeupWorkdays, ...calendar2027.makeupWorkdays]) {
    assert.equal(isChinaWorkday(date), true, `${date} should be a makeup workday`);
  }
});

test('payday reminders advance before 2027 public holidays but respect makeup workdays', async () => {
  const { anniversaryDates } = await import('../lib/anniversary-dates.js');
  const payday = { title: '发薪日', type: 'recurring', repeat: 'monthly', holidayAdvance: 'before-workday', date: '2027-02-05' };
  assert.deepEqual(anniversaryDates(payday, '2027-02-01'), ['2027-02-04', '2027-03-05', '2027-04-02']);
  const makeupSaturday = { ...payday, date: '2027-05-08' };
  assert.deepEqual(anniversaryDates(makeupSaturday, '2027-05-01'), ['2027-05-08', '2027-06-08', '2027-07-08']);
});

test('lunar birthdays use actual Chinese calendar dates, including the lunar year crossing January', async () => {
  const { anniversaryDates, beijingDateKey } = await import('../lib/anniversary-dates.js');
  assert.equal(anniversaryDates({ date: '2000-01-01', calendarType: 'lunar' }, '2026-01-01')[0], '2026-02-17');
  assert.equal(anniversaryDates({ date: '2000-08-15', calendarType: 'lunar' }, '2026-11-26')[0], '2027-09-15');
  assert.equal(beijingDateKey(Date.parse('2026-11-25T16:01Z')), '2026-11-26');
});

test('all five reminder types have stable IDs, Beijing times and no private notes', async () => {
  const { nativeReminderSchedule, nativeSupportsHabitReminders } = await import('../lib/native-reminders.js');
  assert.equal(nativeSupportsHabitReminders('1.1.26'), false);
  assert.equal(nativeSupportsHabitReminders('1.1.27'), true);
  assert.equal(nativeSupportsHabitReminders('1.2.0'), true);
  assert.equal(nativeSupportsHabitReminders('unknown'), false);
  const now = Date.parse('2026-11-26T00:00:00+08:00');
  const source = {
    plans: [{ id: 'task', title: '待办', reminderAt: '2026-11-27T08:00', note: 'private' }, { id: 'done', title: '完成', status: '已完成', reminderAt: '2026-11-27T08:00' }],
    consultations: [
      { id: 'show', title: '追剧', season: 2, airTime: '21:30', episodeSchedule: [1, 2, 2, 3, 4, 5, 6].map(episode => ({ date: '2026-11-27', episode })) },
      { id: 'duplicate', tmdbId: 42, title: '去重', nextAirDate: '2026-11-27', updateEpisodes: '7' },
      { id: 'same', tmdbId: 42, title: '去重', nextAirDate: '2026-11-27', updateEpisodes: '8' },
      { id: 'stopped', title: '不提醒', status: '暂停/弃剧', nextAirDate: '2026-11-27' },
    ],
    anniversaries: [{ id: 'birthday', title: '生日', date: '2000-11-27', type: 'birthday', note: 'private' }, { id: 'holiday', title: '已归档节日', date: '2026-12-01', type: 'countdown', archived: true }],
    subscriptionRecords: [{ id: 'sub', title: '订阅', endDate: '2026-11-29', purchaseType: '订阅会员' }, { id: 'permanent', title: '永久', endDate: '2026-11-29', purchaseType: '永久会员' }],
    habits: [{ id: 'sleep', title: '早睡' }, { id: 'sport', title: '运动' }, { id: 'review', title: '复盘' }],
    done: { review: true },
  };
  const schedule = nativeReminderSchedule(source, now);
  assert.deepEqual([...new Set(schedule.map(item => item.kind))].sort(), ['anniversaries', 'habits', 'subscriptions', 'tasks', 'watch']);
  const show = schedule.find(item => item.id.startsWith('watch:show:'));
  assert.equal(show.at, Date.parse('2026-11-27T20:00:00+08:00'));
  assert.match(show.title, /第2季 第1、2、3、4、5、6集/);
  assert.equal(schedule.filter(item => item.id.startsWith('watch:tmdb-tv-42')).length, 1);
  assert.match(schedule.find(item => item.id.startsWith('watch:tmdb-tv-42')).title, /7、8/);
  assert.equal(schedule.find(item => item.id === 'anniversary:birthday:2026-11-27:1').at, Date.parse('2026-11-26T09:00:00+08:00'));
  assert.equal(schedule.some(item => item.id.startsWith('anniversary:holiday:')), false);
  assert.equal(schedule.find(item => item.id === 'subscription:sub:2026-11-29:3').at, Date.parse('2026-11-26T09:00:00+08:00'));
  assert.equal(schedule.find(item => item.id === 'habits:2026-11-26').at, Date.parse('2026-11-26T21:00:00+08:00'));
  assert.match(schedule.find(item => item.id === 'habits:2026-11-26').title, /2 项.*早睡、运动/);
  assert.doesNotMatch(schedule.find(item => item.id === 'habits:2026-11-26').title, /复盘/);
  assert.equal(schedule.filter(item => item.kind === 'habits').length, 30);
  assert.equal(JSON.stringify(schedule).includes('private'), false);
  assert.equal(JSON.stringify(schedule).includes('不提醒'), false);
  assert.deepEqual(nativeReminderSchedule({}, now), []);
  assert.equal(schedule.some(item => item.id === 'done'), false);
});

test('watch reminders use 20:00 Beijing time regardless of air time and omit inactive shows', async () => {
  const { nativeReminderSchedule } = await import('../lib/native-reminders.js');
  const now = Date.parse('2026-11-26T10:00:00+08:00');
  const active = [
    { id: 'morning', title: '早间更新', airTime: '08:00', nextAirDate: '2026-11-26', updateEpisodes: '3' },
    { id: 'late', title: '深夜更新', airTime: '23:30', episodeSchedule: [{ date: '2026-11-26', episode: 4 }] },
    { id: 'missing', title: '无播出时间', nextAirDate: '2026-11-26' },
    { id: 'invalid', title: '无效播出时间', airTime: 'invalid', nextAirDate: '2026-11-26' },
  ];
  const inactive = ['已归档', '看过的剧', '暂停/弃剧'].map((status, index) => ({
    id: `inactive-${index}`, title: status, status, nextAirDate: '2026-11-26', airTime: '08:00',
  }));
  const schedule = nativeReminderSchedule({ consultations: [...active, ...inactive] }, now);
  assert.equal(schedule.length, active.length);
  assert.ok(schedule.every(item => item.kind === 'watch' && item.at === Date.parse('2026-11-26T20:00:00+08:00')));
  assert.ok(schedule.every(item => item.at > now));
  assert.equal(schedule.some(item => item.id.includes('inactive-')), false);
});

test('watch reminders keep update dates and the existing 24-hour missed-reminder window', async () => {
  const { nativeReminderSchedule } = await import('../lib/native-reminders.js');
  const source = { consultations: [
    { id: 'yesterday', title: '昨天更新', airTime: '23:30', nextAirDate: '2026-11-25' },
    { id: 'today', title: '今天更新', airTime: '08:00', nextAirDate: '2026-11-26' },
    { id: 'tomorrow', title: '明天更新', airTime: '08:00', nextAirDate: '2026-11-27' },
    { id: 'old', title: '过期更新', nextAirDate: '2026-11-24' },
  ] };
  const before = Date.parse('2026-11-26T19:59:00+08:00');
  const beforeSchedule = nativeReminderSchedule(source, before);
  assert.equal(beforeSchedule.find(item => item.id.startsWith('watch:today:')).at, Date.parse('2026-11-26T20:00:00+08:00'));
  assert.ok(beforeSchedule.find(item => item.id.startsWith('watch:today:')).at > before);
  assert.equal(beforeSchedule.find(item => item.id.startsWith('watch:yesterday:')).at, Date.parse('2026-11-25T20:00:00+08:00'));
  assert.equal(beforeSchedule.some(item => item.id.startsWith('watch:old:')), false);
  const after = Date.parse('2026-11-26T20:01:00+08:00');
  const afterSchedule = nativeReminderSchedule(source, after);
  assert.ok(afterSchedule.find(item => item.id.startsWith('watch:today:')).at < after);
  assert.ok(afterSchedule.find(item => item.id.startsWith('watch:tomorrow:')).at > after);
  assert.equal(afterSchedule.some(item => item.id.startsWith('watch:yesterday:')), false);
  assert.equal(afterSchedule.some(item => item.id.startsWith('watch:old:')), false);
});

test('completed habits omit today while future daily reminders remain available', async () => {
  const { nativeReminderSchedule } = await import('../lib/native-reminders.js');
  const now = Date.parse('2026-11-26T10:00:00+08:00');
  const source = {
    habits: [{ id: 'sleep', title: '早睡' }, { id: 'sport', title: '运动' }],
    done: { sleep: true, sport: true },
  };
  const schedule = nativeReminderSchedule(source, now);
  assert.equal(schedule.some(item => item.id === 'habits:2026-11-26'), false);
  assert.equal(schedule.find(item => item.id === 'habits:2026-11-27').at, Date.parse('2026-11-27T21:00:00+08:00'));
  assert.match(schedule.find(item => item.id === 'habits:2026-11-27').title, /早睡、运动/);
});

test('non-task reminders stay within 90 days while explicit task reminders are retained', async () => {
  const { nativeReminderSchedule } = await import('../lib/native-reminders.js');
  const now = Date.parse('2026-11-26T10:00:00+08:00');
  const schedule = nativeReminderSchedule({
    plans: [{ id: 'far-task', title: '远期任务', reminderAt: '2027-06-01T09:00' }],
    anniversaries: [{ id: 'far-anniversary', title: '远期日子', type: 'countdown', date: '2027-06-02' }],
    subscriptionRecords: [{ id: 'far-sub', title: '远期订阅', endDate: '2027-06-03', purchaseType: '订阅会员' }],
  }, now);
  assert.equal(schedule.some(item => item.id === 'far-task'), true);
  assert.equal(schedule.some(item => item.id.startsWith('anniversary:far-anniversary:')), false);
  assert.equal(schedule.some(item => item.id.startsWith('subscription:far-sub:')), false);
});

test('reminders omit records over a day late and calculate phone recharge estimates', async () => {
  const { nativeReminderSchedule } = await import('../lib/native-reminders.js');
  const now = Date.parse('2026-11-26T10:00:00+08:00');
  const schedule = nativeReminderSchedule({
    plans: [{ id: 'old', title: '过去', reminderAt: '2026-11-24T10:00' }],
    subscriptionRecords: [{ id: 'phone', title: '手机话费', purchaseType: '手机话费', purchaseDate: '2026-11-01', billingDay: 29, price: 100, balance: 0 }],
  }, now);
  assert.equal(schedule.some(item => item.id === 'old'), false);
  assert.equal(schedule.filter(item => item.kind === 'subscriptions').length, 2);
  assert.match(schedule[0].title, /按当前余额估算/);
});

test('periodic anniversary reminders are scheduled before and on their next occurrence', async () => {
  const { nativeReminderSchedule } = await import('../lib/native-reminders.js');
  const schedule = nativeReminderSchedule({ anniversaries: [{ id: 'periodic', title: '周期提醒', type: 'recurring', repeat: 'monthly', date: '2026-11-29' }] }, Date.parse('2026-11-28T08:00:00+08:00'));
  assert.equal(schedule.find(item => item.id === 'anniversary:periodic:2026-11-29:1').at, Date.parse('2026-11-28T09:00:00+08:00'));
  assert.equal(schedule.find(item => item.id === 'anniversary:periodic:2026-11-29:0').at, Date.parse('2026-11-29T09:00:00+08:00'));
});

test('payday notifications use the adjusted workday', async () => {
  const { nativeReminderSchedule } = await import('../lib/native-reminders.js');
  const schedule = nativeReminderSchedule({ anniversaries: [{ id: 'payday', title: '发薪日', type: 'recurring', repeat: 'monthly', date: '2026-11-05' }] }, Date.parse('2026-11-01T08:00:00+08:00'));
  assert.equal(schedule.find(item => item.id === 'anniversary:payday:2026-12-04:0').at, Date.parse('2026-12-04T09:00:00+08:00'));
});

test('anniversary card snapshot shares target dates but not original years or private notes', async () => {
  const { widgetSnapshot } = await import('../lib/native-widgets.js');
  const snapshot = widgetSnapshot([], [], 2000, '2026-11-26', [], [], {}, [{ id: 'ann', title: '纪念日', date: '2000-11-27', note: 'private' }, { id: 'archived', title: '已归档节日', date: '2026-12-01', archived: true }]);
  assert.equal(snapshot.anniversaryDetails[0].dates[0], '2026-11-27');
  assert.equal(snapshot.anniversaryDetails.some(item => item.id === 'archived'), false);
  assert.equal(snapshot.anniversaryDetails[0].annual, true);
  assert.match(snapshot.anniversaryDetails[0].icon, /^\/assets-icons\/thiings\/.+\.webp$/);
  assert.ok(snapshot.anniversaryDetails[0].hints.today);
  assert.equal(JSON.stringify(snapshot).includes('private'), false);
  assert.equal(JSON.stringify(snapshot).includes('2000'), true);
  assert.equal(JSON.stringify(snapshot.anniversaryDetails).includes('2000'), false);
});

test('anniversary hints match the occasion and proximity and travel with notifications', async () => {
  const { anniversaryMessage } = await import('../lib/anniversary-messages.js');
  const { nativeReminderSchedule } = await import('../lib/native-reminders.js');
  assert.match(anniversaryMessage({ type: 'birthday' }, 0), /生日快乐/);
  assert.match(anniversaryMessage({ title: '恋爱纪念日' }, 1), /浪漫|彼此/);
  assert.match(anniversaryMessage({ title: '研究生考试' }, 1), /证件|休息/);
  assert.match(anniversaryMessage({ icon: 'exam', title: '重要一天' }, 3), /专注/);
  assert.match(anniversaryMessage({ title: '旅行出发' }, 1), /行李/);
  assert.match(anniversaryMessage({ icon: 'travel' }, 0), /出发/);
  assert.match(anniversaryMessage({ title: '入职周年' }, 0), /努力/);
  assert.match(anniversaryMessage({ type: 'festival' }, 1), /节日/);
  assert.match(anniversaryMessage({ title: '发薪日' }, 0), /核对到账/);
  assert.match(anniversaryMessage({ icon: 'payday' }, 1), /账单/);
  assert.match(anniversaryMessage({ icon: 'extra-valentines-day' }, 1), /浪漫|彼此/);
  assert.notEqual(anniversaryMessage({ type: 'birthday' }, 1), anniversaryMessage({ type: 'birthday' }, 0));
  assert.notEqual(anniversaryMessage({ icon: 'travel' }, 1), anniversaryMessage({ icon: 'travel' }, 100));
  const schedule = nativeReminderSchedule({ anniversaries: [{ id: 'exam', title: '考试', type: 'countdown', date: '2026-11-28' }] }, Date.parse('2026-11-27T00:00:00+08:00'));
  assert.match(schedule.find(item => item.id.endsWith(':1')).title, /明天.*2026-11-28.*\n.*证件/);
  assert.match(schedule.find(item => item.id.endsWith(':0')).title, /今天.*\n.*稳住节奏/);
});
