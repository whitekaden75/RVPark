import { progress } from './statement-matching.js';

const monthLetter = value => new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' }).format(new Date(`${value}-15T12:00:00Z`));
const coverageText = { full: 'On file', part: 'Partly covered', none: 'Missing', upcoming: 'Not due yet' };

// The whole job in three steps, always showing what to do next.
export default function BookkeepingSteps({ board, waiting, unread, failed, onOpen, onReadFiles, uploadButton, year, setYear, currentYear, busy }) {
  const { total, left, percent } = progress(board?.counts);
  const extras = Number(board?.counts?.looseReceipts || 0);
  const next = unread || failed || !total ? 'files' : left ? 'match' : 'tax';
  const steps = [
    ['files', 'Add your files', waiting ? `Reading ${waiting} file${waiting === 1 ? '' : 's'} now. You can leave this page.` : failed ? `${failed} file${failed === 1 ? '' : 's'} could not be read.` : unread ? `${unread} file${unread === 1 ? ' has' : 's have'} not been read yet.` : total ? 'All files are read. Add more any time.' : 'Upload statements and receipts. Photos are fine.',
      <>{uploadButton}{unread ? <button type="button" className="fin-button" disabled={busy} onClick={onReadFiles}>Read {unread} file{unread === 1 ? '' : 's'}</button> : null}{failed ? <button type="button" className="fin-button" onClick={() => onOpen('documents')}>See files</button> : null}</>],
    ['match', 'Match statements', !total ? 'Your statement lines will show up here.' : left ? `${left} of ${total} lines left.${extras ? ` ${extras} extra receipt${extras === 1 ? '' : 's'}.` : ''}` : `All ${total} lines are done.${extras ? ` ${extras} extra receipt${extras === 1 ? '' : 's'} to check.` : ''}`,
      <button type="button" className={`fin-button ${next === 'match' ? 'fin-primary' : ''}`} disabled={!total && !extras} onClick={() => onOpen('match')}>{!left ? 'Open matches' : left === total ? 'Start matching' : 'Keep matching'}</button>],
    ['tax', 'Send the tax package', 'One download with your totals, receipts and statements.', <button type="button" className={`fin-button ${next === 'tax' ? 'fin-primary' : ''}`} onClick={() => onOpen('tax')}>Open tax package</button>],
  ];
  return <><ol className="fin-steps">{steps.map(([key, title, detail, actions], index) => <li key={key} className={next === key ? 'fin-step-next' : ''} aria-current={next === key ? 'step' : undefined}>
    <span className="fin-step-number">{index + 1}</span><div><h2>{title}</h2><p>{detail}</p>{key === 'match' && total ? <div className="match-progress"><div role="progressbar" aria-label="Statement lines finished" aria-valuemin="0" aria-valuemax="100" aria-valuenow={percent}><i style={{ width: `${percent}%` }}/></div></div> : null}<div className="fin-actions">{actions}</div></div>
  </li>)}</ol>
  {board?.accounts ? <article className="fin-panel fin-coverage"><div className="fin-section-title"><div><h2>Statements on file</h2><p>Your tax preparer needs every month for every account.</p></div><select aria-label="Year" value={year} onChange={event => setYear(event.target.value)}>{[0, 1, 2].map(back => String(Number(currentYear) - back)).map(value => <option key={value}>{value}</option>)}</select></div>
    {board.accounts.length ? <div className="fin-table-scroll"><table><thead><tr><th scope="col">Account</th>{board.accounts[0].months.map(item => <th scope="col" key={item.month}>{monthLetter(item.month)}</th>)}</tr></thead><tbody>{board.accounts.map(account => <tr key={account.key}><th scope="row">{account.name}</th>{account.months.map(item => <td key={item.month}><span className={`fin-month fin-month-${item.status}`} title={`${monthLetter(item.month)}: ${coverageText[item.status]}`}><span className="fin-visually-hidden">{coverageText[item.status]}</span>{item.status === 'full' ? '✓' : item.status === 'part' ? '½' : item.status === 'none' ? '✕' : ''}</span></td>)}</tr>)}</tbody></table></div> : <p className="fin-muted">No statements for {year} yet.</p>}
    {board.accounts.length ? <p className="fin-coverage-key"><span className="fin-month fin-month-full">✓</span> On file <span className="fin-month fin-month-part">½</span> Partly covered <span className="fin-month fin-month-none">✕</span> Missing</p> : null}
  </article> : null}</>;
}
