import c from './cloud.module.css';

// The hero's drawing: the homework a station comes with, crossed out, and the
// one line nobody would want taken off them. The strikes draw themselves once
// on arrival; crossed out is the resting frame.

const DONE = [
  'Find a server',
  'Buy a graphics card',
  'Open an account for a model',
  'Set up a voice',
  'Keep up with the updates',
] as const;

export default function HomeworkPad() {
  return (
    <figure className={c.homework}>
      <div className={c.sheets}>
        <span className={c.under} aria-hidden="true" />
        <span className={c.under} aria-hidden="true" />
        <div className={c.page}>
          <p className={c.pageHead}>Homework</p>
          <ul>
            {DONE.map((t) => (
              <li key={t}>
                <s>{t}</s>
              </li>
            ))}
            <li className={c.left}>
              Choose the records
              <svg viewBox="0 0 300 64" preserveAspectRatio="none" aria-hidden="true" focusable="false">
                <path
                  d="M286 22C250 4 120 1 48 10C6 16 2 40 30 52C84 64 226 62 276 46C304 36 296 18 262 10"
                  pathLength={1}
                  vectorEffect="non-scaling-stroke"
                />
              </svg>
            </li>
          </ul>
        </div>
      </div>
      <figcaption>On Hosted, that is all that is left. The other plans cross out less, and cost less.</figcaption>
    </figure>
  );
}
