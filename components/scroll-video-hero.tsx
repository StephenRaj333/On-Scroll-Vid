'use client'

import { useEffect, useRef, useState } from 'react'

const VIDEO_SRC = '/hero.mp4' // swap this with your own 15s video
const FRAME_COUNT = 150 // frames sampled across the full video duration
const MAX_FRAME_WIDTH = 1280 // downscale frames to cap memory usage
const CAPTURE_PLAYBACK_RATE = 3 // capture frames at 3x speed for fast loading
const SCROLL_LENGTH_VH = 500 // total scroll distance driving the video

export function ScrollVideoHero() {
  const containerRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const flipRef = useRef<HTMLDivElement>(null)
  // fixed-size slot array — frames land in their slot as they're captured
  const slotsRef = useRef<(ImageBitmap | null)[]>([])
  const targetProgress = useRef(0)
  const renderedProgress = useRef(-1)
  const smoothProgress = useRef(0)
  const rafRef = useRef<number>(0)
  const [loadProgress, setLoadProgress] = useState(0)
  const [ready, setReady] = useState(false)

  // ---- Capture frames up-front so scrubbing can NEVER stutter ----
  // Strategy: play the video (muted, fast) and grab frames via
  // requestVideoFrameCallback — far faster than a seek loop.
  useEffect(() => {
    let cancelled = false
    slotsRef.current = new Array(FRAME_COUNT).fill(null)

    const video = document.createElement('video')
    video.muted = true
    video.playsInline = true
    video.preload = 'auto'
    video.src = VIDEO_SRC

    const capture = async () => {
      await new Promise<void>((resolve, reject) => {
        video.addEventListener('loadedmetadata', () => resolve(), { once: true })
        video.addEventListener('error', () => reject(new Error('video load failed')), {
          once: true,
        })
      })
      if (cancelled) return

      const duration = video.duration
      const scale = Math.min(1, MAX_FRAME_WIDTH / video.videoWidth)
      const fw = Math.round(video.videoWidth * scale)
      const fh = Math.round(video.videoHeight * scale)
      let captured = 0

      const storeFrame = (slot: number) => {
        // createImageBitmap(video) snapshots the CURRENT frame synchronously
        createImageBitmap(video, {
          resizeWidth: fw,
          resizeHeight: fh,
          resizeQuality: 'medium',
        }).then((bmp) => {
          if (cancelled) {
            bmp.close()
            return
          }
          if (slotsRef.current[slot] === null) {
            slotsRef.current[slot] = bmp
            captured++
            setLoadProgress(Math.min(99, Math.round((captured / FRAME_COUNT) * 100)))
          } else {
            bmp.close()
          }
        })
      }

      const supportsRVFC = 'requestVideoFrameCallback' in HTMLVideoElement.prototype

      if (supportsRVFC) {
        // Fast path: play at 3x, sample frames into their time slot
        const onFrame = (_now: number, meta: { mediaTime: number }) => {
          if (cancelled) return
          const slot = Math.min(
            FRAME_COUNT - 1,
            Math.round((meta.mediaTime / duration) * (FRAME_COUNT - 1)),
          )
          if (slotsRef.current[slot] === null) storeFrame(slot)
          video.requestVideoFrameCallback(onFrame)
        }
        video.requestVideoFrameCallback(onFrame)
        video.playbackRate = CAPTURE_PLAYBACK_RATE
        await video.play()
        await new Promise<void>((resolve) => {
          video.addEventListener('ended', () => resolve(), { once: true })
        })
      } else {
        // Fallback: seek loop (slower, but works everywhere)
        for (let i = 0; i < FRAME_COUNT; i++) {
          if (cancelled) return
          await new Promise<void>((resolve) => {
            video.addEventListener('seeked', () => resolve(), { once: true })
            video.currentTime = Math.min(
              (i / (FRAME_COUNT - 1)) * duration,
              duration - 0.05,
            )
          })
          storeFrame(i)
        }
      }

      // Fill any gaps (skipped frames during fast playback) with a second
      // quick seek pass so every slot has a frame
      for (let i = 0; i < FRAME_COUNT; i++) {
        if (cancelled) return
        if (slotsRef.current[i] !== null) continue
        await new Promise<void>((resolve) => {
          video.addEventListener('seeked', () => resolve(), { once: true })
          video.currentTime = Math.min(
            (i / (FRAME_COUNT - 1)) * duration,
            duration - 0.05,
          )
        })
        storeFrame(i)
      }

      if (!cancelled) {
        setLoadProgress(100)
        setReady(true)
      }
    }

    capture().catch((err) => {
      console.log('[v0] Frame capture error:', err)
    })

    return () => {
      cancelled = true
      video.pause()
      video.src = ''
      slotsRef.current.forEach((b) => b?.close())
      slotsRef.current = []
    }
  }, [])

  // ---- Scroll tracking + lerp-smoothed render loop ----
  useEffect(() => {
    const canvas = canvasRef.current
    const container = containerRef.current
    if (!canvas || !container) return
    const ctx = canvas.getContext('2d')!

    const sizeCanvas = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      canvas.width = window.innerWidth * dpr
      canvas.height = window.innerHeight * dpr
      renderedProgress.current = -1 // force redraw
    }
    sizeCanvas()
    window.addEventListener('resize', sizeCanvas)

    const onScroll = () => {
      const rect = container.getBoundingClientRect()
      const total = rect.height - window.innerHeight
      const scrolled = -rect.top
      targetProgress.current = Math.min(1, Math.max(0, scrolled / total))
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    onScroll()

    // find the nearest available frame to an index (handles frames still loading)
    const nearestFrame = (desired: number): ImageBitmap | null => {
      const slots = slotsRef.current
      for (let offset = 0; offset < FRAME_COUNT; offset++) {
        const below = desired - offset
        const above = desired + offset
        if (below >= 0 && slots[below]) return slots[below]
        if (above < FRAME_COUNT && slots[above]) return slots[above]
      }
      return null
    }

    const coverDraw = (frame: ImageBitmap) => {
      const cw = canvas.width
      const ch = canvas.height
      const scale = Math.max(cw / frame.width, ch / frame.height)
      const dw = frame.width * scale
      const dh = frame.height * scale
      ctx.drawImage(frame, (cw - dw) / 2, (ch - dh) / 2, dw, dh)
    }

    const drawFrame = (progress: number) => {
      if (slotsRef.current.length === 0) return
      // sub-frame position: crossfade between the two adjacent frames so
      // there is never a hard frame swap (this is what kills the "jerk")
      const exact = progress * (FRAME_COUNT - 1)
      const i0 = Math.floor(exact)
      const i1 = Math.min(i0 + 1, FRAME_COUNT - 1)
      const t = exact - i0

      const frameA = nearestFrame(i0)
      if (!frameA) return
      const frameB = i1 !== i0 && t > 0.001 ? nearestFrame(i1) : null

      ctx.clearRect(0, 0, canvas.width, canvas.height)
      ctx.globalAlpha = 1
      coverDraw(frameA)
      if (frameB && frameB !== frameA) {
        ctx.globalAlpha = t
        coverDraw(frameB)
        ctx.globalAlpha = 1
      }
    }

    let lastTime = performance.now()
    const loop = (now: number) => {
      // time-based exponential smoothing — frame-rate independent, and the
      // approach toward the target decelerates continuously (no jerky tail)
      const dt = Math.min((now - lastTime) / 1000, 0.1)
      lastTime = now
      const k = 1 - Math.exp(-6 * dt)
      const diff = targetProgress.current - smoothProgress.current
      smoothProgress.current += diff * k
      // snap only when the remaining motion is far below one frame,
      // so the settle is invisible (crossfade hides sub-frame changes)
      if (Math.abs(targetProgress.current - smoothProgress.current) < 0.00002) {
        smoothProgress.current = targetProgress.current
      }

      if (smoothProgress.current !== renderedProgress.current) {
        drawFrame(smoothProgress.current)

        // The flip only occupies seconds 10–15: the final third of progress.
        // Drive the DOM directly inside the same RAF as the video to avoid
        // React renders and keep both animations perfectly synchronized.
        if (flipRef.current) {
          const flipProgress = Math.min(
            1,
            Math.max(0, (smoothProgress.current - 2 / 3) * 3),
          )
          const reveal = Math.min(1, flipProgress * 8)
          flipRef.current.style.opacity = `${reveal}`
          flipRef.current.style.transform = `rotateX(${flipProgress * 180}deg)`
          flipRef.current.style.visibility = flipProgress > 0 ? 'visible' : 'hidden'
        }

        renderedProgress.current = smoothProgress.current
      }
      rafRef.current = requestAnimationFrame(loop)
    }
    rafRef.current = requestAnimationFrame(loop)

    return () => {
      window.removeEventListener('resize', sizeCanvas)
      window.removeEventListener('scroll', onScroll)
      cancelAnimationFrame(rafRef.current)
    }
  }, [])

  return (
    <section
      ref={containerRef}
      style={{ height: `${SCROLL_LENGTH_VH}vh` }}
      className="relative"
      aria-label="Scroll-driven video hero"
    >
      <div className="sticky top-0 h-screen w-full overflow-hidden bg-background">
        <canvas ref={canvasRef} className="h-full w-full" />

        {/* Loading overlay while frames are being captured */}
        {!ready && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-4 bg-background">
            <p className="font-mono text-sm text-muted-foreground">
              Preparing video {loadProgress}%
            </p>
            <div className="h-px w-48 overflow-hidden bg-border">
              <div
                className="h-full bg-foreground transition-[width] duration-150"
                style={{ width: `${loadProgress}%` }}
              />
            </div>
          </div>
        )}

        {/* Me → We: hidden for seconds 0–10, then flips through seconds 10–15 */}
        <div
          className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center [perspective:1000px]"
          aria-label="Me becomes We"
        >
          <div
            ref={flipRef}
            aria-hidden="true"
            className="relative h-28 w-64 opacity-0 [transform-style:preserve-3d] will-change-[transform,opacity] md:h-40 md:w-96"
            style={{ visibility: 'hidden' }}
          >
            <span
              className="absolute inset-0 flex items-center justify-center font-sans text-8xl font-semibold tracking-tighter text-foreground text-white drop-shadow-lg md:text-9xl"
              style={{
                backfaceVisibility: 'hidden',
                WebkitBackfaceVisibility: 'hidden',
              }}
            >
              ME
            </span>
            <span
              className="absolute inset-0 flex items-center justify-center font-sans text-8xl font-semibold tracking-tighter text-white text-foreground drop-shadow-lg md:text-9xl"
              style={{
                backfaceVisibility: 'hidden',
                WebkitBackfaceVisibility: 'hidden',
                transform: 'rotateX(180deg)',
              }}
            >
              WE
            </span>
          </div>
        </div>

        {/* Overlay copy */}
        {/* <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-end pb-16">
          <h1 className="text-balance px-6 text-center text-4xl font-semibold tracking-tight text-white drop-shadow-lg md:text-6xl">
            Scroll to play
          </h1>
          <p className="mt-3 text-sm text-white/80 drop-shadow">
            The video scrubs with your scroll — fast or slow, it never stutters.
          </p>
          <div className="mt-6 flex h-9 w-5 items-start justify-center rounded-full border border-white/60 p-1">
            <div className="h-2 w-1 animate-bounce rounded-full bg-white/80" />
          </div>
        </div> */}
      </div>
    </section>
  )
}
