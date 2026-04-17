import { useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import Ajv2020 from 'ajv/dist/2020'
import type { ErrorObject } from 'ajv'
import YAML from 'yaml'
import './PtPlannerPage.css'
import { workoutPlanSchema } from './ptPlannerSchema'

type WorkoutSet = {
  targetReps?: number
  targetWeightKg?: number
  targetSeconds?: number
  rpe?: number
  notes?: string
}

type WorkoutItem = {
  id: string
  order: number
  exercise: string
  loadType: 'weighted' | 'bodyweight' | 'timed' | 'distance'
  restSec?: number
  transitionRestSec?: number
  durationMin?: number
  distanceKm?: number
  notes?: string
  sets?: WorkoutSet[]
}

type WorkoutBlock = {
  type: 'warmup' | 'main' | 'accessory' | 'finisher' | 'cooldown'
  name: string
  items: WorkoutItem[]
}

type WorkoutPlan = {
  date: string
  title: string
  focus?: string[]
  notes?: string
  blocks: WorkoutBlock[]
}

type ProgressEntry = {
  done: boolean
  actualReps: string
  actualWeightKg: string
  actualSeconds: string
  actualDurationMin: string
  actualDistanceKm: string
}

type PlannerTask = {
  key: string
  label: string
  target: string
  inputs: Array<'actualReps' | 'actualWeightKg' | 'actualSeconds' | 'actualDurationMin' | 'actualDistanceKm'>
  defaults: Partial<Omit<ProgressEntry, 'done'>>
}

type SessionPayload = {
  id: string
  yamlText: string
  plan: WorkoutPlan
  createdAt: string
}

type ViewMode = 'edit' | 'help' | 'run' | 'result'

type ActiveTimerState = {
  taskKey: string
  remainingSec: number
  totalSec: number
  startedAt: number
  endAt: number
}

type ActiveRestState = ActiveTimerState & {
  itemId: string
  exercise: string
}

const DRAFT_STORAGE_KEY = 'pt-planner-yaml-draft'
const SESSION_STORAGE_PREFIX = 'pt-planner-session:'
const PROGRESS_STORAGE_PREFIX = 'pt-planner-progress:'
const REST_TIMER_STORAGE_PREFIX = 'pt-planner-rest-timer:'
const SECONDS_TIMER_STORAGE_PREFIX = 'pt-planner-seconds-timer:'
const DURATION_TIMER_STORAGE_PREFIX = 'pt-planner-duration-timer:'
const TASK_COMMENT_STORAGE_PREFIX = 'pt-planner-task-comment:'
const SAMPLE_YAML = `date: 2026-04-17
title: 하체 + 어깨
focus:
  - 하체
  - 어깨
notes: 무릎 불편하면 스쿼트 중량 10% 감량
blocks:
  - type: warmup
    name: 워밍업
    items:
      - id: treadmill-walk
        order: 1
        exercise: 러닝머신 걷기
        loadType: timed
        transitionRestSec: 60
        durationMin: 10
        notes: 천천히 체온 올리기
  - type: main
    name: 메인 운동
    items:
      - id: barbell-squat
        order: 2
        exercise: 바벨 스쿼트
        loadType: weighted
        restSec: 120
        transitionRestSec: 180
        notes: 복압 유지
        sets:
          - targetReps: 10
            targetWeightKg: 40
          - targetReps: 8
            targetWeightKg: 50
          - targetReps: 8
            targetWeightKg: 50
      - id: leg-press
        order: 3
        exercise: 레그프레스
        loadType: weighted
        restSec: 90
        transitionRestSec: 120
        sets:
          - targetReps: 12
            targetWeightKg: 80
          - targetReps: 12
            targetWeightKg: 80
          - targetReps: 10
            targetWeightKg: 90
  - type: finisher
    name: 마무리
    items:
      - id: plank
        order: 4
        exercise: 플랭크
        loadType: bodyweight
        restSec: 45
        transitionRestSec: 60
        sets:
          - targetSeconds: 45
          - targetSeconds: 45
          - targetSeconds: 45`

const ajv = new Ajv2020({ allErrors: true, strict: false })
const schemaValidator = ajv.compile(workoutPlanSchema)

const getTaskKey = (itemId: string, taskIndex: number) => `${itemId}:${taskIndex}`
const getSessionStorageKey = (sessionId: string) => `${SESSION_STORAGE_PREFIX}${sessionId}`
const getProgressStorageKey = (sessionId: string) => `${PROGRESS_STORAGE_PREFIX}${sessionId}`
const getRestTimerStorageKey = (sessionId: string) => `${REST_TIMER_STORAGE_PREFIX}${sessionId}`
const getSecondsTimerStorageKey = (sessionId: string) => `${SECONDS_TIMER_STORAGE_PREFIX}${sessionId}`
const getDurationTimerStorageKey = (sessionId: string) => `${DURATION_TIMER_STORAGE_PREFIX}${sessionId}`
const getTaskCommentStorageKey = (sessionId: string) => `${TASK_COMMENT_STORAGE_PREFIX}${sessionId}`

const getNowMs = (): number => Date.now()

const formatElapsedMinutes = (elapsedSec: number) => (elapsedSec / 60).toFixed(1).replace(/\.0$/, '')

function restoreActiveTimer<T extends { remainingSec: number; totalSec: number; startedAt: number; endAt: number }>(timer: T | null): T | null {
  if (!timer) return null

  const remainingSec = Math.max(0, Math.ceil((timer.endAt - getNowMs()) / 1000))
  if (remainingSec <= 0) {
    return null
  }

  return { ...timer, remainingSec }
}

function loadStoredState<T>(storageKey: string): T | null {
  const saved = localStorage.getItem(storageKey)
  if (!saved) return null

  try {
    return JSON.parse(saved) as T
  } catch {
    return null
  }
}

function formatSchemaErrors(errors: ErrorObject[] | null | undefined): string[] {
  if (!errors?.length) {
    return ['schema validation failed']
  }

  const messages = errors.map((error) => {
    const path = error.instancePath || '/'

    if (error.keyword === 'required') {
      const missingProperty = String((error.params as { missingProperty?: string }).missingProperty ?? '')

      if (missingProperty === 'targetWeightKg' && error.instancePath.includes('/sets/')) {
        return `${path} weighted loadType requires targetWeightKg on every set`
      }

      if (missingProperty === 'loadType') {
        return `${path} missing required property: loadType`
      }

      if (missingProperty === 'sets') {
        return `${path} this loadType requires sets`
      }

      if (missingProperty === 'distanceKm') {
        return `${path} distance loadType requires distanceKm`
      }

      return `${path} missing required property: ${missingProperty}`
    }

    if (error.keyword === 'additionalProperties') {
      const additionalProperty = String((error.params as { additionalProperty?: string }).additionalProperty ?? '')
      return `${path} additional property not allowed: ${additionalProperty}`
    }

    if (error.keyword === 'type') {
      const expectedType = String((error.params as { type?: string }).type ?? 'unknown')
      return `${path} invalid type, expected: ${expectedType}`
    }

    if (error.keyword === 'pattern' || error.keyword === 'format') {
      return `${path} invalid format`
    }

    if (error.keyword === 'enum') {
      return `${path} value is not in enum`
    }

    if (error.keyword === 'anyOf') {
      if (error.instancePath.includes('/sets/')) {
        return `${path} must include targetReps or targetSeconds`
      }
      return `${path} loadType rules are not satisfied`
    }

    return `${path} ${error.message ?? 'is invalid'}`
  })

  return [...new Set(messages)]
}

function validateWithSchema(input: unknown): string[] {
  const valid = schemaValidator(input)
  if (!valid) {
    return formatSchemaErrors(schemaValidator.errors)
  }

  const plan = input as WorkoutPlan
  const seenOrders = new Map<number, string[]>()

  plan.blocks.forEach((block, blockIndex) => {
    block.items.forEach((item, itemIndex) => {
      const key = `/blocks/${blockIndex}/items/${itemIndex}`
      const existing = seenOrders.get(item.order) ?? []
      existing.push(key)
      seenOrders.set(item.order, existing)
    })
  })

  const duplicateOrderErrors = [...seenOrders.entries()]
    .filter(([, paths]) => paths.length > 1)
    .map(([order, paths]) => `/blocks duplicate item order: ${order} (${paths.join(', ')})`)

  return duplicateOrderErrors
}
function formatTarget(set: WorkoutSet) {
  const parts: string[] = []
  if (typeof set.targetReps === 'number') parts.push(`${set.targetReps}회`)
  if (typeof set.targetWeightKg === 'number') parts.push(`${set.targetWeightKg}kg`)
  if (typeof set.targetSeconds === 'number') parts.push(`${set.targetSeconds}초`)
  if (typeof set.rpe === 'number') parts.push(`RPE ${set.rpe}`)
  return parts.join(' · ')
}

function buildTasks(item: WorkoutItem): PlannerTask[] {
  if (item.sets?.length) {
    return item.sets.map((set, index) => ({
      key: getTaskKey(item.id, index),
      label: `${index + 1}세트`,
      target: formatTarget(set),
      inputs: [
        ...(typeof set.targetReps === 'number' ? ['actualReps' as const] : []),
        ...(typeof set.targetWeightKg === 'number' ? ['actualWeightKg' as const] : []),
        ...(typeof set.targetSeconds === 'number' ? ['actualSeconds' as const] : []),
      ],
      defaults: {
        ...(typeof set.targetReps === 'number' ? { actualReps: String(set.targetReps) } : {}),
        ...(typeof set.targetWeightKg === 'number' ? { actualWeightKg: String(set.targetWeightKg) } : {}),
        ...(typeof set.targetSeconds === 'number' ? { actualSeconds: String(set.targetSeconds) } : {}),
      },
    }))
  }

  if (typeof item.durationMin === 'number') {
    return [{ key: getTaskKey(item.id, 0), label: '기록', target: `${item.durationMin}분`, inputs: ['actualDurationMin'], defaults: { actualDurationMin: String(item.durationMin) } }]
  }

  return [{ key: getTaskKey(item.id, 0), label: '기록', target: `${item.distanceKm}km`, inputs: ['actualDistanceKm'], defaults: { actualDistanceKm: String(item.distanceKm) } }]
}

function getTaskDefault(): ProgressEntry {
  return { done: false, actualReps: '', actualWeightKg: '', actualSeconds: '', actualDurationMin: '', actualDistanceKm: '' }
}

function mergeEntry(task: PlannerTask, entry?: ProgressEntry): ProgressEntry {
  return { ...getTaskDefault(), ...task.defaults, ...(entry ?? {}) }
}


function TaskField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="pt-task-field">
      <span>{label}</span>
      {children}
    </div>
  )
}

function copyText(value: string) {
  if (navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(value)
  }

  const textarea = document.createElement('textarea')
  textarea.value = value
  textarea.setAttribute('readonly', '')
  textarea.style.position = 'fixed'
  textarea.style.left = '-9999px'
  document.body.appendChild(textarea)
  textarea.select()
  const copied = document.execCommand('copy')
  document.body.removeChild(textarea)
  if (!copied) throw new Error('copy failed')
  return Promise.resolve()
}

function loadTaskComments(sessionId: string | null): Record<string, string> {
  if (!sessionId) return {}
  return loadStoredState<Record<string, string>>(getTaskCommentStorageKey(sessionId)) ?? {}
}

function loadProgress(sessionId: string | null): Record<string, ProgressEntry> {
  if (!sessionId) return {}

  const saved = localStorage.getItem(getProgressStorageKey(sessionId))
  let progress: Record<string, ProgressEntry> = {}

  if (saved) {
    try {
      progress = JSON.parse(saved) as Record<string, ProgressEntry>
    } catch {
      progress = {}
    }
  }

  const secondsTimer = loadStoredState<ActiveTimerState>(getSecondsTimerStorageKey(sessionId))
  if (secondsTimer) {
    const elapsedSec = Math.max(0, Math.min(secondsTimer.totalSec, Math.round((getNowMs() - secondsTimer.startedAt) / 1000)))
    progress[secondsTimer.taskKey] = {
      ...getTaskDefault(),
      ...(progress[secondsTimer.taskKey] ?? {}),
      actualSeconds: String(elapsedSec),
    }
  }

  const durationTimer = loadStoredState<ActiveTimerState>(getDurationTimerStorageKey(sessionId))
  if (durationTimer) {
    const elapsedSec = Math.max(0, Math.min(durationTimer.totalSec, Math.round((getNowMs() - durationTimer.startedAt) / 1000)))
    progress[durationTimer.taskKey] = {
      ...getTaskDefault(),
      ...(progress[durationTimer.taskKey] ?? {}),
      actualDurationMin: formatElapsedMinutes(elapsedSec),
    }
  }

  return progress
}

function readSession(sessionId: string | null): SessionPayload | null {
  if (!sessionId) return null
  const saved = localStorage.getItem(getSessionStorageKey(sessionId))
  if (!saved) return null
  try {
    return JSON.parse(saved) as SessionPayload
  } catch {
    return null
  }
}

function getViewState(): { mode: ViewMode; sessionId: string | null } {
  const params = new URLSearchParams(window.location.search)
  const mode = params.get('mode')
  const sessionId = params.get('session')
  if ((mode === 'run' || mode === 'result') && sessionId) {
    return { mode, sessionId }
  }
  return { mode: 'edit', sessionId: null }
}

function replaceView(mode: ViewMode, sessionId?: string) {
  const url = new URL(window.location.href)
  if (mode === 'edit' || !sessionId) {
    url.searchParams.delete('mode')
    url.searchParams.delete('session')
  } else {
    url.searchParams.set('mode', mode)
    url.searchParams.set('session', sessionId)
  }
  window.history.replaceState({}, '', url)
}

function formatActualValue(task: PlannerTask, entry: ProgressEntry) {
  const parts: string[] = []
  if (task.inputs.includes('actualReps') && entry.actualReps) parts.push(`${entry.actualReps}회`)
  if (task.inputs.includes('actualWeightKg') && entry.actualWeightKg) parts.push(`${entry.actualWeightKg}kg`)
  if (task.inputs.includes('actualSeconds') && entry.actualSeconds) parts.push(`${entry.actualSeconds}초`)
  if (task.inputs.includes('actualDurationMin') && entry.actualDurationMin) parts.push(`${entry.actualDurationMin}분`)
  if (task.inputs.includes('actualDistanceKm') && entry.actualDistanceKm) parts.push(`${entry.actualDistanceKm}km`)
  return parts.join(' · ') || '기록 없음'
}

function buildResultText(plan: WorkoutPlan, progress: Record<string, ProgressEntry>, taskComments: Record<string, string>) {
  const lines = [
    '운동 결과',
    `날짜: ${plan.date}`,
    `제목: ${plan.title}`,
    plan.focus?.length ? `부위: ${plan.focus.join(', ')}` : '',
    plan.notes ? `메모: ${plan.notes}` : '',
    '',
  ].filter(Boolean)

  plan.blocks.forEach((block) => {
    const blockLines: string[] = []

    block.items
      .slice()
      .sort((left, right) => left.order - right.order)
      .forEach((item) => {
        const taskLines = buildTasks(item).map((task) => {
          const entry = mergeEntry(task, progress[task.key])
          if (!entry.done) {
            return `  - ${task.label}: 목표 ${task.target} / 미수행`
          }
          return `  - ${task.label}: 목표 ${task.target} / 실제 ${formatActualValue(task, entry)}`
        })

        if (taskLines.length) {
          buildTasks(item).forEach((task) => {
            const comment = taskComments[task.key]?.trim()
            if (comment) {
              const taskIndex = taskLines.findIndex((line) => line.startsWith(`  - ${task.label}:`))
              if (taskIndex >= 0) {
                taskLines[taskIndex] = `${taskLines[taskIndex]} / \uCF54\uBA58\uD2B8 ${comment}`
              }
            }
          })
          blockLines.push(...taskLines)
        }
      })

    if (blockLines.length) {
      lines.push(`[${block.name}]`)
      lines.push(...blockLines)
      lines.push('')
    }
  })

  return lines.join('\n').trim()
}

function PlanRunner({ session, onFinish, onHome }: { session: SessionPayload; onFinish: () => void; onHome: () => void }) {
  const [progress, setProgress] = useState<Record<string, ProgressEntry>>(() => loadProgress(session.id))
  const [taskComments, setTaskComments] = useState<Record<string, string>>(() => loadTaskComments(session.id))
  const [expandedCommentTaskKey, setExpandedCommentTaskKey] = useState<string | null>(null)
  const [activeRest, setActiveRest] = useState<ActiveRestState | null>(() => restoreActiveTimer(loadStoredState<ActiveRestState>(getRestTimerStorageKey(session.id))))
  const [activeSecondsTimer, setActiveSecondsTimer] = useState<ActiveTimerState | null>(() => restoreActiveTimer(loadStoredState<ActiveTimerState>(getSecondsTimerStorageKey(session.id))))
  const [activeDurationTimer, setActiveDurationTimer] = useState<ActiveTimerState | null>(() => restoreActiveTimer(loadStoredState<ActiveTimerState>(getDurationTimerStorageKey(session.id))))

  useEffect(() => {
    localStorage.setItem(getProgressStorageKey(session.id), JSON.stringify(progress))
  }, [progress, session.id])

  useEffect(() => {
    localStorage.setItem(getTaskCommentStorageKey(session.id), JSON.stringify(taskComments))
  }, [taskComments, session.id])

  useEffect(() => {
    if (!activeRest) {
      localStorage.removeItem(getRestTimerStorageKey(session.id))
      return
    }
    localStorage.setItem(getRestTimerStorageKey(session.id), JSON.stringify(activeRest))
  }, [activeRest, session.id])

  useEffect(() => {
    if (!activeSecondsTimer) {
      localStorage.removeItem(getSecondsTimerStorageKey(session.id))
      return
    }
    localStorage.setItem(getSecondsTimerStorageKey(session.id), JSON.stringify(activeSecondsTimer))
  }, [activeSecondsTimer, session.id])

  useEffect(() => {
    if (!activeDurationTimer) {
      localStorage.removeItem(getDurationTimerStorageKey(session.id))
      return
    }
    localStorage.setItem(getDurationTimerStorageKey(session.id), JSON.stringify(activeDurationTimer))
  }, [activeDurationTimer, session.id])

  useEffect(() => {
    if (!activeRest || activeRest.remainingSec <= 0) return

    const timer = window.setInterval(() => {
      setActiveRest((currentRest) => {
        if (!currentRest) return null

        const now = getNowMs()
        const nextRemainingSec = Math.max(0, Math.ceil((currentRest.endAt - now) / 1000))

        if (nextRemainingSec <= 0) {
          return { ...currentRest, remainingSec: 0 }
        }

        return { ...currentRest, remainingSec: nextRemainingSec }
      })
    }, 1000)

    return () => window.clearInterval(timer)
  }, [activeRest])

  useEffect(() => {
    if (!activeSecondsTimer || activeSecondsTimer.remainingSec <= 0) return

    const timer = window.setInterval(() => {
      setActiveSecondsTimer((currentTimer) => {
        if (!currentTimer) return null

        const now = getNowMs()
        const nextRemainingSec = Math.max(0, Math.ceil((currentTimer.endAt - now) / 1000))
        const elapsedSec = Math.max(0, Math.min(currentTimer.totalSec, Math.round((now - currentTimer.startedAt) / 1000)))

        setProgress((currentProgress) => {
          const currentEntry = currentProgress[currentTimer.taskKey]
          if (!currentEntry) return currentProgress

          return {
            ...currentProgress,
            [currentTimer.taskKey]: {
              ...currentEntry,
              actualSeconds: String(elapsedSec),
            },
          }
        })

        if (nextRemainingSec <= 0) {
          return { ...currentTimer, remainingSec: 0 }
        }

        return { ...currentTimer, remainingSec: nextRemainingSec }
      })
    }, 1000)

    return () => window.clearInterval(timer)
  }, [activeSecondsTimer])

  useEffect(() => {
    if (!activeDurationTimer || activeDurationTimer.remainingSec <= 0) return

    const timer = window.setInterval(() => {
      setActiveDurationTimer((currentTimer) => {
        if (!currentTimer) return null

        const now = getNowMs()
        const nextRemainingSec = Math.max(0, Math.ceil((currentTimer.endAt - now) / 1000))
        const elapsedSec = Math.max(0, Math.min(currentTimer.totalSec, Math.round((now - currentTimer.startedAt) / 1000)))
        const actualMinutes = formatElapsedMinutes(elapsedSec)

        setProgress((currentProgress) => {
          const currentEntry = currentProgress[currentTimer.taskKey]
          if (!currentEntry) return currentProgress

          return {
            ...currentProgress,
            [currentTimer.taskKey]: {
              ...currentEntry,
              actualDurationMin: actualMinutes,
            },
          }
        })

        if (nextRemainingSec <= 0) {
          return { ...currentTimer, remainingSec: 0 }
        }

        return { ...currentTimer, remainingSec: nextRemainingSec }
      })
    }, 1000)

    return () => window.clearInterval(timer)
  }, [activeDurationTimer])

  const sortedBlocks = session.plan.blocks.map((block) => ({ ...block, items: [...block.items].sort((left, right) => left.order - right.order) }))
  const allTasks = sortedBlocks.flatMap((block) => block.items.flatMap((item) => buildTasks(item)))
  const globalNextTaskKey = allTasks.find((task) => !mergeEntry(task, progress[task.key]).done)?.key
  const completedTasks = allTasks.filter((task) => mergeEntry(task, progress[task.key]).done).length
  const remainingTasks = allTasks.length - completedTasks
  const completionRate = allTasks.length ? Math.round((completedTasks / allTasks.length) * 100) : 0

  const setField = (task: PlannerTask, field: keyof ProgressEntry, value: string | boolean) => {
    setProgress((current) => ({
      ...current,
      [task.key]: { ...mergeEntry(task, current[task.key]), [field]: value },
    }))
  }

  const setTaskComment = (taskKey: string, value: string) => {
    setTaskComments((current) => ({
      ...current,
      [taskKey]: value,
    }))
  }

  const toggleTaskComment = (taskKey: string) => {
    setExpandedCommentTaskKey((current) => (current === taskKey ? null : taskKey))
  }

  const handleTaskToggle = (task: PlannerTask, item: WorkoutItem, tasks: PlannerTask[], checked: boolean) => {
    setField(task, 'done', checked)

    if (!checked) {
      setActiveRest((current) => (current?.taskKey === task.key ? null : current))
      setActiveSecondsTimer((current) => (current?.taskKey === task.key ? null : current))
      setActiveDurationTimer((current) => (current?.taskKey === task.key ? null : current))
      return
    }

    const taskIndex = tasks.findIndex((currentTask) => currentTask.key === task.key)
    const hasNextTask = taskIndex >= 0 && taskIndex < tasks.length - 1
    const restDuration = hasNextTask ? item.restSec : item.transitionRestSec

    if (typeof restDuration === 'number' && restDuration > 0) {
      const startedAt = getNowMs()
      setActiveRest({
        itemId: item.id,
        taskKey: task.key,
        exercise: item.exercise,
        remainingSec: restDuration,
        totalSec: restDuration,
        startedAt,
        endAt: startedAt + restDuration * 1000,
      })
    }
  }

  const handleSecondsTimer = (task: PlannerTask, entry: ProgressEntry) => {
    if (activeSecondsTimer?.taskKey === task.key) {
      const elapsedSec = Math.max(0, Math.min(activeSecondsTimer.totalSec, Math.round((getNowMs() - activeSecondsTimer.startedAt) / 1000)))

      setProgress((current) => ({
        ...current,
        [task.key]: {
          ...mergeEntry(task, current[task.key]),
          actualSeconds: String(elapsedSec),
        },
      }))
      setActiveSecondsTimer(null)
      return
    }

    const seconds = Number(entry.actualSeconds || '0')
    if (!Number.isFinite(seconds) || seconds <= 0) {
      return
    }

    const startedAt = getNowMs()
    setProgress((current) => ({
      ...current,
      [task.key]: {
        ...mergeEntry(task, current[task.key]),
        actualSeconds: '0',
      },
    }))
    setActiveSecondsTimer({
      taskKey: task.key,
      remainingSec: seconds,
      totalSec: seconds,
      startedAt,
      endAt: startedAt + seconds * 1000,
    })
  }

  const handleDurationTimer = (task: PlannerTask, entry: ProgressEntry) => {
    if (activeDurationTimer?.taskKey === task.key) {
      const elapsedSec = Math.max(0, Math.min(activeDurationTimer.totalSec, Math.round((getNowMs() - activeDurationTimer.startedAt) / 1000)))
      const actualMinutes = formatElapsedMinutes(elapsedSec)

      setProgress((current) => ({
        ...current,
        [task.key]: {
          ...mergeEntry(task, current[task.key]),
          actualDurationMin: actualMinutes,
        },
      }))
      setActiveDurationTimer(null)
      return
    }

    const minutes = Number(entry.actualDurationMin || '0')
    if (!Number.isFinite(minutes) || minutes <= 0) {
      return
    }

    const totalSec = Math.round(minutes * 60)
    const startedAt = getNowMs()
    setProgress((current) => ({
      ...current,
      [task.key]: {
        ...mergeEntry(task, current[task.key]),
        actualDurationMin: '0',
      },
    }))
    setActiveDurationTimer({
      taskKey: task.key,
      remainingSec: totalSec,
      totalSec,
      startedAt,
      endAt: startedAt + totalSec * 1000,
    })
  }

  return (
    <main className="pt-page-shell pt-run-shell">
      <section className="pt-hero-card">
        <div className="pt-top-handle"><button type="button" className="ghost" onClick={onHome}>메인으로</button></div>
        <p className="pt-eyebrow">PT Planner</p>
        <h1>{session.plan.title}</h1>
        <p className="pt-hero-copy">오늘 운동 계획을 보면서 한 세트씩 체크하세요. 완료한 세트 아래에서 휴식 시간을 확인하고, 강조된 다음 세트로 이어서 진행하면 됩니다.</p>
      </section>

      <section className="pt-panel pt-board-panel">
        <div className="pt-panel-heading">
          <div><p className="pt-panel-kicker">운동 진행</p><h2>{session.plan.date}</h2></div>
          {session.plan.focus?.length ? <p className="pt-chip-row">{session.plan.focus.join(' / ')}</p> : null}
        </div>
        <p className="pt-panel-help">체크박스 옆 입력칸은 실제 수행 기록입니다. 기본으로 목표값이 들어가 있으니, 실제로 다르게 했을 때만 바꾸면 됩니다.</p>
        <div className="pt-summary-grid">
          <article className="pt-summary-card"><span>전체</span><strong>{allTasks.length}</strong></article>
          <article className="pt-summary-card"><span>완료</span><strong>{completedTasks}</strong></article>
          <article className="pt-summary-card"><span>남음</span><strong>{remainingTasks}</strong></article>
          <article className="pt-summary-card"><span>진행률</span><strong>{completionRate}%</strong></article>
        </div>
        {session.plan.notes ? <p className="pt-plan-note">주의: {session.plan.notes}</p> : null}
        <div className="pt-block-list">
          {sortedBlocks.map((block) => (
            <section key={`${block.type}-${block.name}`} className="pt-block-card">
              <div className="pt-block-header"><p>{block.type}</p><h3>{block.name}</h3></div>
              <div className="pt-exercise-list">
                {block.items.map((item) => {
                  const tasks = buildTasks(item)
                  const doneCount = tasks.filter((task) => mergeEntry(task, progress[task.key]).done).length
                  const cardStateClass = doneCount === 0 ? ' is-idle' : doneCount === tasks.length ? ' is-complete' : ' is-active'
                  return (
                    <article key={item.id} className={`pt-exercise-card${cardStateClass}`}>
                      <div className="pt-exercise-head">
                        <div><p className="pt-order">#{item.order}</p><h4>{item.exercise}</h4></div>
                        <div className="pt-exercise-meta"><span>{doneCount}/{tasks.length} 완료</span>{typeof item.restSec === 'number' ? <span>세트 휴식 {item.restSec}초</span> : null}{typeof item.transitionRestSec === 'number' ? <span>운동 간 휴식 {item.transitionRestSec}초</span> : null}</div>
                      </div>
                      {item.notes ? <p className="pt-exercise-note">{item.notes}</p> : null}
                      <div className="pt-task-list">
                        {tasks.map((task) => {
                          const entry = mergeEntry(task, progress[task.key])
                          const showRest = activeRest?.itemId === item.id && activeRest.taskKey === task.key
                          const remainingRestSec = showRest ? activeRest.remainingSec : 0
                          const restMinutes = String(Math.floor(remainingRestSec / 60)).padStart(2, '0')
                          const restSeconds = String(remainingRestSec % 60).padStart(2, '0')
                          return (
                            <div key={task.key} className="pt-task-stack">
                              <label className={`pt-task-row${entry.done ? ' is-done' : ''}${globalNextTaskKey === task.key && !entry.done ? ' is-next' : ''}`}>
                                <input type="checkbox" checked={entry.done} onChange={(event) => handleTaskToggle(task, item, tasks, event.target.checked)} />
                                <div className="pt-task-main"><strong>{task.label}</strong><span>{task.target}</span></div>
                                {entry.done ? (
                                  <div className="pt-task-inputs">
                                    {task.inputs.includes('actualReps') ? <TaskField label={"\uD69F\uC218"}><input type="number" inputMode="numeric" placeholder={"\uC2E4\uC81C \uD68C\uC218"} value={entry.actualReps} onChange={(event) => setField(task, "actualReps", event.target.value)} /></TaskField> : null}
                                    {task.inputs.includes('actualWeightKg') ? <TaskField label={"\uBB34\uAC8C(kg)"}><input type="number" inputMode="decimal" placeholder={"\uC2E4\uC81C kg"} value={entry.actualWeightKg} onChange={(event) => setField(task, "actualWeightKg", event.target.value)} /></TaskField> : null}
                                    {task.inputs.includes('actualSeconds') ? <TaskField label={"\uC2DC\uAC04(\uCD08)"}><div className="pt-timer-control"><input type="number" inputMode="numeric" placeholder={"\uC2E4\uC81C \uCD08"} value={entry.actualSeconds} onChange={(event) => setField(task, "actualSeconds", event.target.value)} /><button type="button" className="secondary" onClick={() => handleSecondsTimer(task, entry)}>{activeSecondsTimer?.taskKey === task.key ? "\uC815\uC9C0" : "\uC2DC\uC791"}</button></div></TaskField> : null}
                                    {task.inputs.includes('actualDurationMin') ? <TaskField label={"\uC2DC\uAC04(\uBD84)"}><div className="pt-timer-control"><input type="number" inputMode="numeric" placeholder={"\uC2E4\uC81C \uBD84"} value={entry.actualDurationMin} onChange={(event) => setField(task, "actualDurationMin", event.target.value)} /><button type="button" className="secondary" onClick={() => handleDurationTimer(task, entry)}>{activeDurationTimer?.taskKey === task.key ? "\uC815\uC9C0" : "\uC2DC\uC791"}</button>{activeDurationTimer?.taskKey === task.key ? <span className="pt-inline-timer">{`${String(Math.floor(activeDurationTimer.remainingSec / 60)).padStart(2, "0")}:${String(activeDurationTimer.remainingSec % 60).padStart(2, "0")}`}</span> : null}</div></TaskField> : null}
                                    {task.inputs.includes('actualDistanceKm') ? <TaskField label={"\uAC70\uB9AC(km)"}><input type="number" inputMode="decimal" placeholder={"\uC2E4\uC81C km"} value={entry.actualDistanceKm} onChange={(event) => setField(task, "actualDistanceKm", event.target.value)} /></TaskField> : null}
                                  </div>
                                ) : task.inputs.includes('actualSeconds') ? (
                                  <div className="pt-task-inputs">
                                    <TaskField label={"\uC2DC\uAC04(\uCD08)"}><div className="pt-timer-control"><input type="number" inputMode="numeric" placeholder={"\uC2E4\uC81C \uCD08"} value={entry.actualSeconds} onChange={(event) => setField(task, "actualSeconds", event.target.value)} /><button type="button" className="secondary" onClick={() => handleSecondsTimer(task, entry)}>{activeSecondsTimer?.taskKey === task.key ? "\uC815\uC9C0" : "\uC2DC\uC791"}</button></div></TaskField>
                                  </div>
                                ) : task.inputs.includes('actualDurationMin') ? (
                                  <div className="pt-task-inputs">
                                    <TaskField label={"\uC2DC\uAC04(\uBD84)"}><div className="pt-timer-control"><input type="number" inputMode="numeric" placeholder={"\uC2E4\uC81C \uBD84"} value={entry.actualDurationMin} onChange={(event) => setField(task, "actualDurationMin", event.target.value)} /><button type="button" className="secondary" onClick={() => handleDurationTimer(task, entry)}>{activeDurationTimer?.taskKey === task.key ? "\uC815\uC9C0" : "\uC2DC\uC791"}</button>{activeDurationTimer?.taskKey === task.key ? <span className="pt-inline-timer">{`${String(Math.floor(activeDurationTimer.remainingSec / 60)).padStart(2, "0")}:${String(activeDurationTimer.remainingSec % 60).padStart(2, "0")}`}</span> : null}</div></TaskField>
                                  </div>
                                ) : (
                                  <div className="pt-task-hint">체크 후 필요할 때만 값 수정</div>
                                )}
                                <div className="pt-task-comment-toggle"><button type="button" className="secondary" onClick={() => toggleTaskComment(task.key)}>{expandedCommentTaskKey === task.key ? "\uCF54\uBA58\uD2B8 \uB2EB\uAE30" : taskComments[task.key]?.trim() ? "\uCF54\uBA58\uD2B8 \uBCF4\uAE30" : "\uCF54\uBA58\uD2B8 \uC791\uC131"}</button></div>
                              </label>
                              {expandedCommentTaskKey === task.key ? <textarea className="pt-task-comment" value={taskComments[task.key] ?? ""} onChange={(event) => setTaskComment(task.key, event.target.value)} placeholder={"\uC774 \uC138\uD2B8\uC5D0\uC11C \uB0A8\uAE38 \uCF54\uBA58\uD2B8"} aria-label={`${task.label} \uCF54\uBA58\uD2B8`} /> : null}
                              {showRest ? (
                                <div className="pt-rest-inline">
                                  <strong>{activeRest.exercise} 휴식</strong>
                                  <span>{remainingRestSec > 0 ? `${restMinutes}:${restSeconds} 남음` : '휴식 끝'}</span>
                                  <button type="button" className="secondary" onClick={() => setActiveRest(null)}>휴식 끝</button>
                                </div>
                              ) : null}
                            </div>
                          )
                        })}
                      </div>
                    </article>
                  )
                })}
              </div>
            </section>
          ))}
        </div>
        <div className="pt-actions-row">
          <button type="button" className="primary" onClick={onFinish}>운동 종료</button>
        </div>
      </section>
    </main>
  )
}
function ResultPage({ session, onBack, onHome }: { session: SessionPayload; onBack: () => void; onHome: () => void }) {
  const progress = useMemo(() => loadProgress(session.id), [session.id])
  const taskComments = useMemo(() => loadTaskComments(session.id), [session.id])
  const resultText = useMemo(() => buildResultText(session.plan, progress, taskComments), [progress, session.plan, taskComments])
  const [copyStatus, setCopyStatus] = useState('')

  const handleCopy = async () => {
    try {
      await copyText(resultText)
      setCopyStatus('운동 결과를 복사했습니다.')
      window.setTimeout(() => setCopyStatus(''), 1800)
    } catch {
      setCopyStatus('복사에 실패했습니다.')
    }
  }

  return (
    <main className="pt-page-shell pt-run-shell">
      <section className="pt-hero-card">
        <div className="pt-top-handle"><button type="button" className="ghost" onClick={onHome}>메인으로</button></div>
        <p className="pt-eyebrow">PT Planner</p>
        <h1>운동 종료</h1>
        <p className="pt-hero-copy">운동이 끝났습니다. 아래 내용을 복사해 GPT에 보내면 다음 피드백이나 다음 운동 계획에 바로 활용할 수 있습니다.</p>
      </section>

      <section className="pt-panel pt-result-panel">
        <div className="pt-panel-heading">
          <div><p className="pt-panel-kicker">운동 결과</p><h2>{session.plan.title} · {session.plan.date}</h2></div>
          <div className="pt-input-actions">
            <button type="button" className="secondary" onClick={onBack}>운동으로 돌아가기</button>
            <button type="button" className="primary" onClick={handleCopy}>복사</button>
          </div>
        </div>
        <textarea className="pt-result-output" value={resultText} readOnly aria-label="Workout result output" />
        {copyStatus ? <p className="pt-copy-status">{copyStatus}</p> : null}
      </section>
    </main>
  )
}

function HelpPage({ onHome }: { onHome: () => void }) {
  return (
    <main className="pt-page-shell pt-run-shell">
      <section className="pt-hero-card">
        <div className="pt-top-handle"><button type="button" className="ghost" onClick={onHome}>메인으로</button></div>
        <p className="pt-eyebrow">PT Planner</p>
        <h1>사용법</h1>
        <p className="pt-hero-copy">처음부터 끝까지 한 번에 따라갈 수 있게 흐름만 간단히 정리했습니다.</p>
      </section>

      <section className="pt-panel pt-help-panel">
        <div className="pt-panel-heading">
          <div><p className="pt-panel-kicker">1. 메인</p><h2>운동 계획 입력하기</h2></div>
        </div>
        <div className="pt-help-list">
          <div className="pt-help-item"><strong>ChatGPT에 요청하기</strong><span>지침 링크를 먼저 알려주고, 오늘 운동 계획을 세워달라는 문구를 함께 보냅니다.</span></div>
          <figure className="pt-help-shot"><img src="/usage-assets/chatgpt-plan-request.jpg" alt="ChatGPT에게 지침 링크를 주고 운동 계획을 요청하는 예시" /><figcaption>예시 문구: 지침을 읽고 지침대로 오늘의 운동계획을 세워줘. 어떤 경우에도 지침대로만 해.</figcaption></figure>
          <div className="pt-help-item"><strong>운동 계획 붙여넣기</strong><span>ChatGPT가 만든 운동 계획을 입력창에 붙여넣습니다.</span></div>
          <div className="pt-help-item"><strong>시작</strong><span>검증이 끝나면 바로 운동 플랜 화면으로 넘어갑니다.</span></div>
        </div>
      </section>

      <section className="pt-panel pt-help-panel">
        <div className="pt-panel-heading">
          <div><p className="pt-panel-kicker">2. 운동플랜</p><h2>운동 진행하기</h2></div>
        </div>
        <div className="pt-help-list">
          <div className="pt-help-item"><strong>세트 체크</strong><span>완료한 세트부터 차례대로 체크합니다.</span></div>
          <div className="pt-help-item"><strong>실제 수행값 수정</strong><span>목표와 다르게 했을 때만 회수, 중량, 시간을 수정합니다.</span></div>
          <div className="pt-help-item"><strong>휴식 타이머 확인</strong><span>세트를 체크하면 휴식 시간이 자동으로 시작되고, 필요하면 직접 종료할 수 있습니다.</span></div>
        </div>
      </section>

      <section className="pt-panel pt-help-panel">
        <div className="pt-panel-heading">
          <div><p className="pt-panel-kicker">3. 운동종료</p><h2>결과 정리하기</h2></div>
        </div>
        <div className="pt-help-list">
          <div className="pt-help-item"><strong>운동 종료</strong><span>마지막에 운동 종료를 누르면 결과 화면으로 넘어갑니다.</span></div>
          <div className="pt-help-item"><strong>복사</strong><span>정리된 결과를 복사해 GPT에 보내면 피드백이나 다음 계획에 활용할 수 있습니다.</span></div>
          <div className="pt-help-item"><strong>미수행 기록</strong><span>체크하지 않은 세트도 미수행으로 함께 정리됩니다.</span></div>
        </div>
      </section>
    </main>
  )
}
export default function PtPlannerPage() {
  const initialView = useMemo(() => getViewState(), [])
  const [viewMode, setViewMode] = useState<ViewMode>(initialView.mode)
  const [sessionId, setSessionId] = useState<string | null>(initialView.sessionId)
  const [yamlText, setYamlText] = useState(() => {
    const saved = localStorage.getItem(DRAFT_STORAGE_KEY)
    if (!saved || saved === SAMPLE_YAML) {
      return ''
    }
    return saved
  })
  const [copyStatus, setCopyStatus] = useState('')

  const promptUrl = `${window.location.origin}/pt-guide/workout-plan-ai-prompt.html`
  const session = useMemo(() => readSession(sessionId), [sessionId])

  useEffect(() => {
    if (viewMode === 'edit') {
      localStorage.setItem(DRAFT_STORAGE_KEY, yamlText)
    }
  }, [viewMode, yamlText])

  const validation = useMemo(() => {
    if (!yamlText.trim()) {
      return { plan: null, errors: [] as string[], empty: true }
    }

    try {
      const parsed = YAML.parse(yamlText) as WorkoutPlan
      const errors = validateWithSchema(parsed)
      if (errors.length) {
        return { plan: null, errors, empty: false }
      }
      return { plan: parsed, errors: [] as string[], empty: false }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { plan: null, errors: [message], empty: false }
    }
  }, [yamlText])

  const handleReset = () => {
    setYamlText(SAMPLE_YAML)
    setCopyStatus('')
  }

  const handleClear = () => {
    setYamlText('')
    setCopyStatus('')
  }

  const handleCopyLink = async (value: string) => {
    try {
      await copyText(value)
      setCopyStatus('링크를 복사했습니다.')
      window.setTimeout(() => setCopyStatus(''), 1800)
    } catch {
      setCopyStatus('복사에 실패했습니다.')
    }
  }

  const handleCopyErrors = async () => {
    if (!validation.errors.length) return

    try {
      await copyText(validation.errors.join('\n'))
      setCopyStatus('에러 로그를 복사했습니다.')
      window.setTimeout(() => setCopyStatus(''), 1800)
    } catch {
      setCopyStatus('복사에 실패했습니다.')
    }
  }

  const handleStart = () => {
    if (!validation.plan) return
    const nextSessionId = `session-${getNowMs()}-${Math.random().toString(36).slice(2, 8)}`
    const payload: SessionPayload = {
      id: nextSessionId,
      yamlText,
      plan: validation.plan,
      createdAt: new Date().toISOString(),
    }

    localStorage.setItem(getSessionStorageKey(nextSessionId), JSON.stringify(payload))
    localStorage.removeItem(getProgressStorageKey(nextSessionId))
    localStorage.removeItem(getTaskCommentStorageKey(nextSessionId))

    replaceView('run', nextSessionId)
    setSessionId(nextSessionId)
    setViewMode('run')
  }

  if (viewMode === 'help') {
    return (
      <HelpPage
        onHome={() => {
          replaceView('edit')
          setViewMode('edit')
        }}
      />
    )
  }

  if ((viewMode === 'run' || viewMode === 'result') && session) {
    if (viewMode === 'run') {
      return (
        <PlanRunner
          session={session}
          onHome={() => {
            replaceView('edit')
            setSessionId(null)
            setViewMode('edit')
          }}
          onFinish={() => {
            replaceView('result', session.id)
            setViewMode('result')
          }}
        />
      )
    }

    return (
      <ResultPage
        session={session}
        onHome={() => {
          replaceView('edit')
          setSessionId(null)
          setViewMode('edit')
        }}
        onBack={() => {
          replaceView('run', session.id)
          setViewMode('run')
        }}
      />
    )
  }

  return (
    <main className="pt-page-shell">
      <section className="pt-hero-card">
        <div className="pt-hero-actions"><button type="button" className="secondary" onClick={() => { replaceView('help'); setViewMode('help') }}>사용법</button></div>
        <p className="pt-eyebrow">PT Planner</p>
        <h1>오늘 운동 준비</h1>
        <p className="pt-hero-copy">AI가 만든 운동 계획을 붙여넣고 시작하면, 바로 운동 플랜 화면으로 넘어가 진행할 수 있습니다.</p>
        <div className="pt-link-grid">
          <div className="pt-link-card"><strong>AI 지침 링크</strong><a href={promptUrl}>{promptUrl}</a><button type="button" onClick={() => void handleCopyLink(promptUrl)}>복사</button></div>
        </div>
        {copyStatus ? <p className="pt-copy-status">{copyStatus}</p> : null}
      </section>

      <section className="pt-panel pt-input-panel pt-input-panel-single">
        <div className="pt-panel-heading">
          <div><p className="pt-panel-kicker">1. AI 출력 붙여넣기</p><h2>운동 계획 입력하기</h2></div>
          <div className="pt-input-actions"><button type="button" className="secondary" onClick={handleReset}>예시 불러오기</button><button type="button" className="secondary" onClick={handleClear}>지우기</button></div>
        </div>
        <textarea className="pt-yaml-input" value={yamlText} onChange={(event) => setYamlText(event.target.value)} spellCheck={false} aria-label="Workout YAML input" placeholder="운동 계획 붙여넣기" />
        {validation.empty ? (
          <div className="pt-ok-box"><strong>운동 계획을 기다리는 중</strong><span>AI가 만든 운동 계획을 붙여넣거나 예시를 불러와서 시작할 수 있습니다.</span></div>
        ) : validation.errors.length ? (
          <div className="pt-error-box"><div className="pt-error-head"><strong>검증 실패</strong><button type="button" className="secondary" onClick={() => void handleCopyErrors()}>에러 복사</button></div><ul>{validation.errors.map((error) => <li key={error}>{error}</li>)}</ul></div>
        ) : (
          <div className="pt-ok-box"><strong>운동 플랜 준비 완료</strong><span>이제 시작을 누르면 운동 플랜 화면으로 바로 넘어갑니다.</span></div>
        )}
        <div className="pt-actions-row">
          <button type="button" className="primary" onClick={handleStart} disabled={!validation.plan}>시작</button>
        </div>
      </section>
    </main>
  )
}






































