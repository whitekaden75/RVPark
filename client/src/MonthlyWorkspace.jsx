import CalendarMonth from '@mui/icons-material/CalendarMonth';
import ElectricMeterOutlined from '@mui/icons-material/ElectricMeterOutlined';
import GroupOutlined from '@mui/icons-material/GroupOutlined';
import SettingsOutlined from '@mui/icons-material/SettingsOutlined';
import './bookkeeping.css';
import './monthly-workspace.css';

const views = [
  ['tracking', 'Payment tracker', CalendarMonth],
  ['billing', 'Guests & billing', GroupOutlined],
  ['meters', 'Electric meters', ElectricMeterOutlined],
  ['settings', 'Settings', SettingsOutlined],
];

export default function MonthlyWorkspace({ view, onView, today, currentGuests, children }) {
  return <section className="finance-workspace monthly-workspace" aria-labelledby="monthly-workspace-title">
    <header className="fin-hero monthly-workspace-hero">
      <div>
        <span className="fin-eyebrow"><span className="fin-dot" /> Riverpark · Monthly workspace</span>
        <h1 id="monthly-workspace-title">Monthly guests</h1>
        <p>Track rent, manage guest billing, and keep meter readings up to date.</p>
      </div>
      <div className="monthly-today">
        <GroupOutlined aria-hidden="true" />
        <div><strong>{currentGuests == null ? '—' : `${currentGuests} staying today`}</strong><small>{today}</small></div>
      </div>
    </header>
    <div className="fin-toolbar monthly-workspace-toolbar">
      <nav className="fin-tabs" aria-label="Monthly views">
        {views.map(([key, label, Icon]) => <button key={key} type="button" className={view === key ? 'active' : ''}
          aria-current={view === key ? 'page' : undefined} onClick={() => onView(key)}><Icon aria-hidden="true" />{label}</button>)}
      </nav>
    </div>
    {children}
  </section>;
}
