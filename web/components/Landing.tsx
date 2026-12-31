import Skyline from './art/Skyline';
import Masthead from './landing/Masthead';
import DialFooter from './landing/DialFooter';
import Hero from './landing/Hero';
import PageStage from './landing/PageStage';
import {
  Console,
  Faces,
  Galaxy,
  LivePlayer,
  Requests,
  SongChanges,
  Studio,
  TheBox,
  TheDJ,
  TheDoctor,
  TuneIn,
  YourStack,
} from './landing/Sections';
import styles from './landing/landing.module.css';
import type { ShowcaseStation } from '@/lib/stations';

export default function Landing({ stations = [] }: { stations?: ShowcaseStation[] }) {
  return (
    <div className={styles.page}>
      <a
        href="#landing-main"
        className="sr-only z-50 bg-bg px-4 py-2 text-[12px] font-bold tracking-[0.18em] text-ink uppercase focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:border focus:border-ink"
      >
        Skip to content
      </a>
      <Masthead dock />

      <main id="landing-main" className={styles.rhythm}>
        <Hero />
        <LivePlayer stations={stations} />
        <Faces />
        <TheDJ />
        <SongChanges />
        <Galaxy />
        <YourStack />
        <Requests />
        <Studio />
        <Console />
        <TheBox />
        <TheDoctor />
        {/* A town of receivers standing on the closing section's top edge. */}
        <div className={styles.skyBand}>
          <Skyline />
        </div>
        <TuneIn />
      </main>
      <DialFooter />
      <PageStage rootId="landing-main" />
    </div>
  );
}
