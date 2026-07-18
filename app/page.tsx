import { LenisProvider } from '@/components/lenis-provider';
import { ScrollVideoHero } from '@/components/scroll-video-hero';

export default function Page() {
  return (
    <LenisProvider>
      <main>
        <ScrollVideoHero />

        {/* Next section — you reach this once the video finishes */}
        <section className="flex min-h-screen flex-col items-center justify-center gap-4 bg-background px-6">
          <h2 className="text-balance text-center text-3xl font-semibold tracking-tight text-foreground md:text-5xl">
            Next section
          </h2>
          <p className="max-w-md text-center leading-relaxed text-muted-foreground">
            The video hero is done — scrolling continues naturally into the rest
            of the page.
          </p>
        </section>
      </main>
    </LenisProvider>
  )
}
