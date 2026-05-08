import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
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
  id?: string
  order: number
  exercise: string
  loadType: 'weighted' | 'bodyweight' | 'timed' | 'distance'
  restSec?: number
  transitionRestSec?: number
  targetIncline?: number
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
  actualIncline: string
}

type PlannerTask = {
  key: string
  label: string
  target: string
  inputs: Array<'actualReps' | 'actualWeightKg' | 'actualSeconds' | 'actualDurationMin' | 'actualDistanceKm' | 'actualIncline'>
  defaults: Partial<Omit<ProgressEntry, 'done'>>
}

type SessionPayload = {
  id: string
  yamlText: string
  plan: WorkoutPlan
  createdAt: string
  startedAt: string
  finishedAt?: string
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
  itemKey: string
  exercise: string
}

type ExerciseGuide = {
  target: string
  summary: string
  cues: string[]
  mistakes: string[]
  caution: string
  imageUrl: string
  imageFullUrl: string
  imageLinkUrl: string
  videoUrl: string
}

type ExerciseImageCandidate = {
  thumbUrl: string
  imageUrl: string
  sourceUrl: string
}

type ExerciseGuideDraft = {
  target: string
  summary: string
  cues: string
  mistakes: string
  caution: string
}

type SelectedExerciseState = {
  name: string
  loadType: WorkoutItem['loadType']
}

type WakeLockSentinelLike = {
  released: boolean
  release: () => Promise<void>
}

type NavigatorWithWakeLock = Navigator & {
  wakeLock?: {
    request: (type: 'screen') => Promise<WakeLockSentinelLike>
  }
}

type SoundLevel = 'off' | 'medium' | 'loud'

const DRAFT_STORAGE_KEY = 'pt-planner-yaml-draft'
const SESSION_STORAGE_PREFIX = 'pt-planner-session:'
const PROGRESS_STORAGE_PREFIX = 'pt-planner-progress:'
const REST_TIMER_STORAGE_PREFIX = 'pt-planner-rest-timer:'
const SECONDS_TIMER_STORAGE_PREFIX = 'pt-planner-seconds-timer:'
const DURATION_TIMER_STORAGE_PREFIX = 'pt-planner-duration-timer:'
const TASK_COMMENT_STORAGE_PREFIX = 'pt-planner-task-comment:'
const EXERCISE_LIBRARY_STORAGE_KEY = 'pt-planner-exercise-library-v2'
const WAKE_LOCK_PREFERENCE_KEY = 'pt-planner-wake-lock-enabled'
const SOUND_LEVEL_STORAGE_KEY = 'pt-planner-sound-level'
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
      - order: 1
        exercise: 러닝머신 걷기
        loadType: timed
        transitionRestSec: 60
        durationMin: 10
        targetIncline: 3
        notes: 천천히 체온 올리기
  - type: main
    name: 메인 운동
    items:
      - order: 2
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
      - order: 3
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
      - order: 4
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

const getItemKey = (item: WorkoutItem) => `${item.order}:${normalizeExerciseName(item.exercise)}`
const getTaskKey = (itemKey: string, taskIndex: number) => `${itemKey}:${taskIndex}`
const getSessionStorageKey = (sessionId: string) => `${SESSION_STORAGE_PREFIX}${sessionId}`
const getProgressStorageKey = (sessionId: string) => `${PROGRESS_STORAGE_PREFIX}${sessionId}`
const getRestTimerStorageKey = (sessionId: string) => `${REST_TIMER_STORAGE_PREFIX}${sessionId}`
const getSecondsTimerStorageKey = (sessionId: string) => `${SECONDS_TIMER_STORAGE_PREFIX}${sessionId}`
const getDurationTimerStorageKey = (sessionId: string) => `${DURATION_TIMER_STORAGE_PREFIX}${sessionId}`
const getTaskCommentStorageKey = (sessionId: string) => `${TASK_COMMENT_STORAGE_PREFIX}${sessionId}`

const getNowMs = (): number => Date.now()
let plannerAudioContext: AudioContext | null = null

function ensurePlannerAudioContext() {
  const AudioContextCtor = window.AudioContext || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!AudioContextCtor) return null

  if (!plannerAudioContext) {
    plannerAudioContext = new AudioContextCtor()
  }

  if (plannerAudioContext.state === 'suspended') {
    plannerAudioContext.resume().catch(() => {})
  }

  return plannerAudioContext
}

function playCountdownBeep(peakGain = 0.16) {
  const audioContext = ensurePlannerAudioContext()
  if (!audioContext) return

  const oscillator = audioContext.createOscillator()
  const gainNode = audioContext.createGain()
  const now = audioContext.currentTime

  oscillator.type = 'square'
  oscillator.frequency.setValueAtTime(880, now)
  gainNode.gain.setValueAtTime(0.0001, now)
  gainNode.gain.exponentialRampToValueAtTime(peakGain, now + 0.01)
  gainNode.gain.exponentialRampToValueAtTime(0.0001, now + 0.12)

  oscillator.connect(gainNode)
  gainNode.connect(audioContext.destination)
  oscillator.start(now)
  oscillator.stop(now + 0.13)
}

function playTimerDoneBeep(peakGain = 0.22) {
  const audioContext = ensurePlannerAudioContext()
  if (!audioContext) return

  const oscillator = audioContext.createOscillator()
  const gainNode = audioContext.createGain()
  const now = audioContext.currentTime

  oscillator.type = 'triangle'
  oscillator.frequency.setValueAtTime(1320, now)
  gainNode.gain.setValueAtTime(0.0001, now)
  gainNode.gain.exponentialRampToValueAtTime(peakGain, now + 0.01)
  gainNode.gain.exponentialRampToValueAtTime(0.0001, now + 0.2)

  oscillator.connect(gainNode)
  gainNode.connect(audioContext.destination)
  oscillator.start(now)
  oscillator.stop(now + 0.22)
}

function maybePlayCountdownBeep(timerKey: string, remainingSec: number, markerRef: React.MutableRefObject<string>, onBeep: () => void) {
  if (remainingSec < 1 || remainingSec > 3) return

  const nextMarker = `${timerKey}:${remainingSec}`
  if (markerRef.current === nextMarker) return

  markerRef.current = nextMarker
  onBeep()
}

function maybePlayTimerDoneBeep(timerKey: string, remainingSec: number, markerRef: React.MutableRefObject<string>, onBeep: () => void) {
  if (remainingSec !== 0) return

  const nextMarker = `${timerKey}:done`
  if (markerRef.current === nextMarker) return

  markerRef.current = nextMarker
  onBeep()
}

function formatKstDateTime(value?: string) {
  if (!value) return '-'

  const formatter = new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })

  const parts = Object.fromEntries(formatter.formatToParts(new Date(value)).map((part) => [part.type, part.value]))
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`
}

function formatElapsedTime(startedAt?: string, endedAt?: string) {
  if (!startedAt) return '-'

  const startMs = new Date(startedAt).getTime()
  const endMs = endedAt ? new Date(endedAt).getTime() : getNowMs()
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
    return '-'
  }

  const totalSec = Math.floor((endMs - startMs) / 1000)
  const hours = Math.floor(totalSec / 3600)
  const minutes = Math.floor((totalSec % 3600) / 60)
  const seconds = totalSec % 60

  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

const formatElapsedMinutes = (elapsedSec: number) => (elapsedSec / 60).toFixed(1).replace(/\.0$/, '')
const isRenderableImageUrl = (value: string) => /^https?:\/\//i.test(value) || value.includes('/wiki/Special:FilePath/')
const compactExerciseName = (value: string) => value.trim().toLowerCase().replace(/[\s\-_/()]+/g, '')
const EXERCISE_ALIASES: Record<string, string> = {
  [compactExerciseName('레그프레스')]: compactExerciseName('레그프레스'),
  [compactExerciseName('레그 프레스')]: compactExerciseName('레그프레스'),
  [compactExerciseName('45도 레그프레스')]: compactExerciseName('레그프레스'),
  [compactExerciseName('45도레그프레스')]: compactExerciseName('레그프레스'),
  [compactExerciseName('바벨 스쿼트')]: compactExerciseName('바벨스쿼트'),
  [compactExerciseName('바벨스쿼트')]: compactExerciseName('바벨스쿼트'),
  [compactExerciseName('백 스쿼트')]: compactExerciseName('바벨스쿼트'),
  [compactExerciseName('백스쿼트')]: compactExerciseName('바벨스쿼트'),
  [compactExerciseName('플랭크')]: compactExerciseName('플랭크'),
  [compactExerciseName('프론트 플랭크')]: compactExerciseName('플랭크'),
  [compactExerciseName('프론트플랭크')]: compactExerciseName('플랭크'),
}
const normalizeExerciseName = (value: string) => {
  const compact = compactExerciseName(value)
  const canonical = compact
    .replace(/스트레칭/g, '스트레치')
  return EXERCISE_ALIASES[canonical] ?? canonical
}
const buildExerciseImageSearchUrl = (searchTerm: string) =>
  `https://www.google.com/search?tbm=isch&q=${encodeURIComponent(searchTerm)}`
const buildExerciseVideoSearchUrl = (exerciseName: string) => `https://www.youtube.com/results?search_query=${encodeURIComponent(`${exerciseName} 운동 자세`)}`
const buildProxyImageUrl = (imageUrl: string) => `/api/image-proxy?url=${encodeURIComponent(imageUrl)}`

const INITIAL_EXERCISE_LIBRARY: Record<string, ExerciseGuide> = {
  [normalizeExerciseName('바벨 스쿼트')]: {
    target: '바벨 스쿼트',
    summary: '발 전체로 바닥을 밀고, 가슴과 복압을 유지한 채 앉았다가 일어납니다.',
    cues: ['발과 무릎 방향을 맞춥니다.', '내려갈 때 엉덩이와 무릎을 함께 접습니다.', '올라올 때 발 전체로 강하게 밀어냅니다.'],
    mistakes: ['무릎이 안쪽으로 모입니다.', '허리가 말리거나 상체가 과하게 숙여집니다.'],
    caution: '무릎 통증이 있으면 중량과 가동범위를 줄입니다.',
    imageUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/Barbell%20pad%20back%20squat.jpg?width=768',
    imageFullUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/Barbell%20pad%20back%20squat.jpg',
    imageLinkUrl: buildExerciseImageSearchUrl('barbell squat form'),
    videoUrl: buildExerciseVideoSearchUrl('바벨 스쿼트'),
  },
  [normalizeExerciseName('레그프레스')]: {
    target: '레그프레스',
    summary: '발판을 밀어낼 때 무릎을 잠그지 말고, 허리가 뜨지 않게 유지합니다.',
    cues: ['엉덩이와 허리를 시트에 고정합니다.', '내려올 때 무릎이 안쪽으로 모이지 않게 합니다.', '밀어낼 때 발 전체로 균등하게 힘을 줍니다.'],
    mistakes: ['무릎을 끝까지 잠급니다.', '허리가 시트에서 뜹니다.'],
    caution: '무릎이나 허리에 부담이 있으면 깊이를 줄입니다.',
    imageUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/Leg%20Press%20Machine.jpg?width=768',
    imageFullUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/Leg%20Press%20Machine.jpg',
    imageLinkUrl: buildExerciseImageSearchUrl('leg press form'),
    videoUrl: buildExerciseVideoSearchUrl('레그프레스'),
  },
  [normalizeExerciseName('플랭크')]: {
    target: '플랭크',
    summary: '머리부터 발뒤꿈치까지 일직선을 유지하고 복부에 계속 힘을 줍니다.',
    cues: ['어깨 바로 아래에 팔꿈치를 둡니다.', '배와 엉덩이에 힘을 주어 몸통을 고정합니다.', '목을 꺾지 말고 시선은 바닥을 봅니다.'],
    mistakes: ['엉덩이가 과하게 올라가거나 처집니다.', '허리가 꺾인 상태로 버팁니다.'],
    caution: '허리 통증이 느껴지면 시간을 줄이거나 자세를 다시 잡습니다.',
    imageUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/Fitness%20enthusiast%20performs%20plank%20exercise%20at%20home%20on%20yoga%20mat.jpg?width=768',
    imageFullUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/Fitness%20enthusiast%20performs%20plank%20exercise%20at%20home%20on%20yoga%20mat.jpg',
    imageLinkUrl: buildExerciseImageSearchUrl('plank form'),
    videoUrl: buildExerciseVideoSearchUrl('플랭크'),
  },
}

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

function withAutoGuideLinks(
  exerciseName: string,
  guide: Omit<ExerciseGuide, 'imageUrl' | 'imageFullUrl' | 'imageLinkUrl' | 'videoUrl'> &
    Partial<Pick<ExerciseGuide, 'imageUrl' | 'imageFullUrl' | 'imageLinkUrl' | 'videoUrl'>>,
): ExerciseGuide {
  return {
    ...guide,
    imageUrl: guide.imageUrl?.trim() || '',
    imageFullUrl: guide.imageFullUrl?.trim() || guide.imageUrl?.trim() || '',
    imageLinkUrl: guide.imageLinkUrl?.trim() || buildExerciseImageSearchUrl(exerciseName),
    videoUrl: guide.videoUrl?.trim() || buildExerciseVideoSearchUrl(exerciseName),
  }
}

function draftToGuide(exerciseName: string, draft: ExerciseGuideDraft): ExerciseGuide {
  return withAutoGuideLinks(exerciseName, {
    target: draft.target.trim() || exerciseName,
    summary: draft.summary.trim(),
    cues: draft.cues.split('\n').map((value) => value.trim()).filter(Boolean),
    mistakes: draft.mistakes.split('\n').map((value) => value.trim()).filter(Boolean),
    caution: draft.caution.trim(),
  })
}

function buildDynamicGuide(exerciseName: string, loadType: WorkoutItem['loadType']): ExerciseGuide {
  const loadTypeCopy = {
    weighted: {
      summary: `${exerciseName}은 중량 운동입니다. 시작 전 링크에서 자세를 먼저 확인하고, 중량보다 안정된 자세를 우선합니다.`,
      cues: ['호흡과 복압을 먼저 잡고 시작합니다.', '반동보다 통제된 움직임으로 반복합니다.', '통증이 있으면 중량과 가동범위를 줄입니다.'],
      mistakes: ['중량을 급하게 올립니다.', '내려가는 구간을 통제하지 못합니다.'],
      caution: '워밍업 세트로 먼저 움직임을 점검합니다.',
    },
    bodyweight: {
      summary: `${exerciseName}은 맨몸 운동입니다. 몸통 정렬을 먼저 잡고, 반동 없이 자세를 유지합니다.`,
      cues: ['머리부터 골반까지 정렬을 유지합니다.', '목과 어깨에 불필요한 힘을 빼고 호흡합니다.', '가능한 범위에서 반복 품질을 유지합니다.'],
      mistakes: ['속도만 빠르게 가져갑니다.', '자세가 무너지는데 반복을 계속합니다.'],
      caution: '관절 통증이 있으면 시간을 줄이거나 난도를 낮춥니다.',
    },
    timed: {
      summary: `${exerciseName}은 시간 기반 운동입니다. 목표 시간보다 자세 유지와 호흡 리듬을 우선합니다.`,
      cues: ['처음부터 너무 빠르게 시작하지 않습니다.', '호흡 리듬을 일정하게 유지합니다.', '자세가 무너지기 전에 강도를 조절합니다.'],
      mistakes: ['초반에 과하게 힘을 씁니다.', '피로가 오면 자세를 놓칩니다.'],
      caution: '타이머를 보면서 현재 자세가 유지되는지 함께 확인합니다.',
    },
    distance: {
      summary: `${exerciseName}은 거리 기반 운동입니다. 속도보다 페이스와 움직임의 안정성을 우선합니다.`,
      cues: ['처음부터 과속하지 않고 일정 페이스를 유지합니다.', '호흡과 보폭 또는 리듬을 일정하게 가져갑니다.', '피로가 오면 페이스를 낮춰 자세를 유지합니다.'],
      mistakes: ['초반에 과속합니다.', '페이스가 무너지는데 계속 밀어붙입니다.'],
      caution: '통증이 생기면 즉시 속도를 낮추거나 중단합니다.',
    },
  }[loadType]

  return withAutoGuideLinks(exerciseName, {
    target: exerciseName,
    summary: loadTypeCopy.summary,
    cues: loadTypeCopy.cues,
    mistakes: loadTypeCopy.mistakes,
    caution: loadTypeCopy.caution,
  })
}

function loadExerciseLibrary(): Record<string, ExerciseGuide> {
  const saved = loadStoredState<Record<string, ExerciseGuide>>(EXERCISE_LIBRARY_STORAGE_KEY)
  if (!saved) {
    return INITIAL_EXERCISE_LIBRARY
  }

  const normalizedSaved = Object.fromEntries(
    Object.entries(saved).map(([key, guide]) => [key, withAutoGuideLinks(guide.target || key, guide)]),
  )

  return { ...INITIAL_EXERCISE_LIBRARY, ...normalizedSaved }
}

function normalizeExerciseLibrary(library: Record<string, ExerciseGuide>): Record<string, ExerciseGuide> {
  return Object.fromEntries(
    Object.entries(library).map(([key, guide]) => [normalizeExerciseName(guide.target || key), withAutoGuideLinks(guide.target || key, guide)]),
  )
}

function toGuideDraft(exerciseName: string, guide?: ExerciseGuide): ExerciseGuideDraft {
  return {
    target: guide?.target ?? exerciseName,
    summary: guide?.summary ?? '',
    cues: guide?.cues.join('\n') ?? '',
    mistakes: guide?.mistakes.join('\n') ?? '',
    caution: guide?.caution ?? '',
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
  const itemKey = getItemKey(item)
  const inclineTarget = typeof item.targetIncline === 'number' ? `경사 ${item.targetIncline}` : ''

  if (item.sets?.length) {
    return item.sets.map((set, index) => ({
      key: getTaskKey(itemKey, index),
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
    return [{
      key: getTaskKey(itemKey, 0),
      label: '기록',
      target: [item.durationMin ? `${item.durationMin}분` : '', inclineTarget].filter(Boolean).join(' · '),
      inputs: ['actualDurationMin', ...(typeof item.targetIncline === 'number' ? ['actualIncline' as const] : [])],
      defaults: {
        actualDurationMin: String(item.durationMin),
        ...(typeof item.targetIncline === 'number' ? { actualIncline: String(item.targetIncline) } : {}),
      },
    }]
  }

  return [{
    key: getTaskKey(itemKey, 0),
    label: '기록',
    target: [typeof item.distanceKm === 'number' ? `${item.distanceKm}km` : '', inclineTarget].filter(Boolean).join(' · '),
    inputs: ['actualDistanceKm', ...(typeof item.targetIncline === 'number' ? ['actualIncline' as const] : [])],
    defaults: {
      actualDistanceKm: String(item.distanceKm),
      ...(typeof item.targetIncline === 'number' ? { actualIncline: String(item.targetIncline) } : {}),
    },
  }]
}

function getTaskDefault(): ProgressEntry {
  return { done: false, actualReps: '', actualWeightKg: '', actualSeconds: '', actualDurationMin: '', actualDistanceKm: '', actualIncline: '' }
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

function ExerciseGuideSheet({
  exerciseName,
  guide,
  imageUrl,
  imageFullUrl,
  imageLinkUrl,
  videoUrl,
  isDynamicFallback,
  imageLoading,
  imageError,
  imageCandidates,
  hasPrevImageCandidates,
  hasNextImageCandidates,
  draft,
  editMode,
  onClose,
  onEdit,
  onDraftChange,
  onRegenerate,
  onPickImage,
  onOpenImage,
  onPrevImageCandidates,
  onNextImageCandidates,
}: {
  exerciseName: string
  guide: ExerciseGuide
  imageUrl: string
  imageFullUrl: string
  imageLinkUrl: string
  videoUrl: string
  isDynamicFallback: boolean
  imageLoading: boolean
  imageError: string
  imageCandidates: ExerciseImageCandidate[]
  hasPrevImageCandidates: boolean
  hasNextImageCandidates: boolean
  draft: ExerciseGuideDraft
  editMode: boolean
  onClose: () => void
  onEdit: (value: boolean) => void
  onDraftChange: (field: keyof ExerciseGuideDraft, value: string) => void
  onRegenerate: () => void
  onPickImage: (candidate: ExerciseImageCandidate) => void
  onOpenImage: (imageUrl: string) => void
  onPrevImageCandidates: () => void
  onNextImageCandidates: () => void
}) {
  return (
    <div className="pt-guide-overlay" onClick={onClose} role="presentation">
      <section className="pt-guide-sheet" onClick={(event) => event.stopPropagation()}>
        <div className="pt-guide-head">
          <div>
            <p className="pt-panel-kicker">운동 설명</p>
            <h3>{exerciseName}</h3>
          </div>
          <button type="button" className="ghost" onClick={onClose}>닫기</button>
        </div>

        {editMode ? (
          <div className="pt-guide-form">
            <label>
              <span>운동 이름</span>
              <input value={draft.target} onChange={(event) => onDraftChange('target', event.target.value)} />
            </label>
            <label>
              <span>한 줄 설명</span>
              <textarea value={draft.summary} onChange={(event) => onDraftChange('summary', event.target.value)} />
            </label>
            <label>
              <span>자세 포인트</span>
              <textarea value={draft.cues} onChange={(event) => onDraftChange('cues', event.target.value)} placeholder={'한 줄에 하나씩 입력'} />
            </label>
            <label>
              <span>자주 하는 실수</span>
              <textarea value={draft.mistakes} onChange={(event) => onDraftChange('mistakes', event.target.value)} placeholder={'한 줄에 하나씩 입력'} />
            </label>
            <label>
              <span>주의사항</span>
              <textarea value={draft.caution} onChange={(event) => onDraftChange('caution', event.target.value)} />
            </label>
            <div className="pt-guide-actions">
              <button type="button" className="secondary" onClick={() => onEdit(false)}>편집 닫기</button>
            </div>
          </div>
        ) : (
          <div className="pt-guide-body">
            {isRenderableImageUrl(imageUrl) ? (
              <button
                type="button"
                className="pt-guide-image-link"
                onClick={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  onOpenImage(imageFullUrl || imageUrl)
                }}
              >
                <img className="pt-guide-image" src={buildProxyImageUrl(imageUrl)} alt={`${exerciseName} 자세 사진`} loading="lazy" />
              </button>
            ) : null}
            {imageLoading ? <p className="pt-guide-image-loading">이미지 찾는 중...</p> : null}
            {imageError ? <p className="pt-guide-image-error">{imageError}</p> : null}
            {!imageUrl && imageCandidates.length ? (
              <div className="pt-guide-candidate-section">
                <div className="pt-guide-candidate-nav">
                  <button type="button" className="secondary" onClick={onPrevImageCandidates} disabled={!hasPrevImageCandidates}>이전</button>
                  <button type="button" className="secondary" onClick={onNextImageCandidates} disabled={!hasNextImageCandidates}>다음</button>
                </div>
                <div className="pt-guide-candidate-grid">
                  {imageCandidates.map((candidate, index) => (
                    <button
                      key={`${candidate.thumbUrl}-${index}`}
                      type="button"
                      className="pt-guide-candidate"
                      onClick={() => onPickImage(candidate)}
                    >
                      <img src={candidate.thumbUrl} alt={`${exerciseName} 후보 이미지 ${index + 1}`} loading="lazy" />
                      <span>후보 {index + 1}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            <p><strong>한 줄 설명:</strong> {guide.summary}</p>
            <div className="pt-guide-links">
              <a href={imageLinkUrl} target="_blank" rel="noreferrer">이미지 더보기</a>
              <a href={videoUrl} target="_blank" rel="noreferrer">영상 보기</a>
            </div>
            {guide.cues.length ? (
              <div>
                <strong>자세 포인트</strong>
                <ul>{guide.cues.map((cue) => <li key={cue}>{cue}</li>)}</ul>
              </div>
            ) : null}
            {guide.mistakes.length ? (
              <div>
                <strong>자주 하는 실수</strong>
                <ul>{guide.mistakes.map((mistake) => <li key={mistake}>{mistake}</li>)}</ul>
              </div>
            ) : null}
            {guide.caution ? <p><strong>주의사항:</strong> {guide.caution}</p> : null}
            <div className="pt-guide-actions">
              <button type="button" className="secondary" onClick={onRegenerate}>재생성</button>
              <button type="button" className="secondary" onClick={() => onEdit(true)}>{isDynamicFallback ? '직접 수정' : '설명 수정'}</button>
            </div>
          </div>
        )}
      </section>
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
  if (task.inputs.includes('actualIncline') && entry.actualIncline) parts.push(`경사 ${entry.actualIncline}`)
  return parts.join(' · ') || '기록 없음'
}

function buildResultText(session: SessionPayload, progress: Record<string, ProgressEntry>, taskComments: Record<string, string>) {
  const lines = [
    '운동 결과',
    `날짜: ${session.plan.date}`,
    `제목: ${session.plan.title}`,
    `시작: ${formatKstDateTime(session.startedAt || session.createdAt)}`,
    `종료: ${formatKstDateTime(session.finishedAt)}`,
    `운동시간: ${formatElapsedTime(session.startedAt || session.createdAt, session.finishedAt)}`,
    session.plan.focus?.length ? `부위: ${session.plan.focus.join(', ')}` : '',
    session.plan.notes ? `메모: ${session.plan.notes}` : '',
    '',
  ].filter(Boolean)

  session.plan.blocks.forEach((block) => {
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
  const [exerciseLibrary, setExerciseLibrary] = useState<Record<string, ExerciseGuide>>(() => loadExerciseLibrary())
  const [serverLibraryReady, setServerLibraryReady] = useState(false)
  const [selectedExercise, setSelectedExercise] = useState<SelectedExerciseState | null>(null)
  const [guideEditMode, setGuideEditMode] = useState(false)
  const [guideDraft, setGuideDraft] = useState<ExerciseGuideDraft>({ target: '', summary: '', cues: '', mistakes: '', caution: '' })
  const [imageLoading, setImageLoading] = useState(false)
  const [imageError, setImageError] = useState('')
  const [imageCandidates, setImageCandidates] = useState<ExerciseImageCandidate[]>([])
  const [imageCandidatePage, setImageCandidatePage] = useState(0)
  const [imageViewerUrl, setImageViewerUrl] = useState('')
  const [elapsedNow, setElapsedNow] = useState(() => getNowMs())
  const [isSoundTesting, setIsSoundTesting] = useState(false)
  const [keepScreenAwake, setKeepScreenAwake] = useState(() => localStorage.getItem(WAKE_LOCK_PREFERENCE_KEY) !== 'false')
  const [soundLevel, setSoundLevel] = useState<SoundLevel>(() => {
    const stored = localStorage.getItem(SOUND_LEVEL_STORAGE_KEY)
    return stored === 'off' || stored === 'medium' || stored === 'loud' ? stored : 'loud'
  })
  const [wakeLockStatus, setWakeLockStatus] = useState<'idle' | 'active' | 'unsupported' | 'error'>('idle')
  const [activeRest, setActiveRest] = useState<ActiveRestState | null>(() => restoreActiveTimer(loadStoredState<ActiveRestState>(getRestTimerStorageKey(session.id))))
  const [activeSecondsTimer, setActiveSecondsTimer] = useState<ActiveTimerState | null>(() => restoreActiveTimer(loadStoredState<ActiveTimerState>(getSecondsTimerStorageKey(session.id))))
  const [activeDurationTimer, setActiveDurationTimer] = useState<ActiveTimerState | null>(() => restoreActiveTimer(loadStoredState<ActiveTimerState>(getDurationTimerStorageKey(session.id))))
  const restBeepMarkerRef = useRef('')
  const secondsBeepMarkerRef = useRef('')
  const durationBeepMarkerRef = useRef('')
  const soundTestTimeoutsRef = useRef<number[]>([])
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null)
  const playConfiguredCountdownBeep = useCallback(() => {
    if (soundLevel === 'off') return
    playCountdownBeep(soundLevel === 'loud' ? 0.16 : 0.1)
  }, [soundLevel])
  const playConfiguredDoneBeep = useCallback(() => {
    if (soundLevel === 'off') return
    playTimerDoneBeep(soundLevel === 'loud' ? 0.22 : 0.14)
  }, [soundLevel])

  useEffect(() => {
    const timer = window.setInterval(() => setElapsedNow(getNowMs()), 1000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => () => {
    soundTestTimeoutsRef.current.forEach((timeoutId) => window.clearTimeout(timeoutId))
    soundTestTimeoutsRef.current = []
  }, [])

  useEffect(() => {
    let cancelled = false

    const releaseWakeLock = async () => {
      const sentinel = wakeLockRef.current
      wakeLockRef.current = null
      if (!sentinel || sentinel.released) return

      try {
        await sentinel.release()
      } catch {
        // ignore release failures during cleanup
      }
    }

    const requestWakeLock = async () => {
      const wakeLockApi = (navigator as NavigatorWithWakeLock).wakeLock
      if (!wakeLockApi?.request) {
        if (!cancelled) {
          setWakeLockStatus('unsupported')
        }
        return
      }

      if (document.visibilityState !== 'visible') {
        return
      }

      try {
        if (wakeLockRef.current?.released === false) {
          if (!cancelled) {
            setWakeLockStatus('active')
          }
          return
        }

        const sentinel = await wakeLockApi.request('screen')
        if (cancelled) {
          await sentinel.release().catch(() => {})
          return
        }

        wakeLockRef.current = sentinel
        setWakeLockStatus('active')
      } catch {
        if (!cancelled) {
          setWakeLockStatus('error')
        }
      }
    }

    if (!keepScreenAwake) {
      releaseWakeLock().catch(() => {})
      return
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        requestWakeLock().catch(() => {})
        return
      }

      setWakeLockStatus((current) => (current === 'unsupported' ? current : 'idle'))
    }

    requestWakeLock().catch(() => {})
    document.addEventListener('visibilitychange', handleVisibilityChange)

    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      releaseWakeLock().catch(() => {})
    }
  }, [keepScreenAwake])

  useEffect(() => {
    localStorage.setItem(getProgressStorageKey(session.id), JSON.stringify(progress))
  }, [progress, session.id])

  useEffect(() => {
    localStorage.setItem(getTaskCommentStorageKey(session.id), JSON.stringify(taskComments))
  }, [taskComments, session.id])

  useEffect(() => {
    localStorage.setItem(EXERCISE_LIBRARY_STORAGE_KEY, JSON.stringify(exerciseLibrary))
  }, [exerciseLibrary])

  useEffect(() => {
    localStorage.setItem(WAKE_LOCK_PREFERENCE_KEY, String(keepScreenAwake))
  }, [keepScreenAwake])

  useEffect(() => {
    localStorage.setItem(SOUND_LEVEL_STORAGE_KEY, soundLevel)
  }, [soundLevel])

  useEffect(() => {
    let cancelled = false

    fetch('/api/exercise-library')
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(`exercise library ${response.status}`)
        }
        return response.json() as Promise<{ library?: Record<string, ExerciseGuide> }>
      })
      .then((payload) => {
        if (cancelled) return
        const serverLibrary = normalizeExerciseLibrary(payload.library ?? {})
        setExerciseLibrary((current) => ({ ...current, ...serverLibrary }))
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) {
          setServerLibraryReady(true)
        }
      })

    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!serverLibraryReady) {
      return
    }

    const timer = window.setTimeout(() => {
      fetch('/api/exercise-library', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ library: exerciseLibrary }),
      }).catch(() => {})
    }, 300)

    return () => window.clearTimeout(timer)
  }, [exerciseLibrary, serverLibraryReady])

  useEffect(() => {
    if (!activeRest) {
      restBeepMarkerRef.current = ''
      localStorage.removeItem(getRestTimerStorageKey(session.id))
      return
    }
    localStorage.setItem(getRestTimerStorageKey(session.id), JSON.stringify(activeRest))
  }, [activeRest, session.id])

  useEffect(() => {
    if (!activeSecondsTimer) {
      secondsBeepMarkerRef.current = ''
      localStorage.removeItem(getSecondsTimerStorageKey(session.id))
      return
    }
    localStorage.setItem(getSecondsTimerStorageKey(session.id), JSON.stringify(activeSecondsTimer))
  }, [activeSecondsTimer, session.id])

  useEffect(() => {
    if (!activeDurationTimer) {
      durationBeepMarkerRef.current = ''
      localStorage.removeItem(getDurationTimerStorageKey(session.id))
      return
    }
    localStorage.setItem(getDurationTimerStorageKey(session.id), JSON.stringify(activeDurationTimer))
  }, [activeDurationTimer, session.id])

  useEffect(() => {
    if (!activeRest) return

    maybePlayTimerDoneBeep(activeRest.taskKey, activeRest.remainingSec, restBeepMarkerRef, playConfiguredDoneBeep)
    if (activeRest.remainingSec <= 0) return

    maybePlayCountdownBeep(activeRest.taskKey, activeRest.remainingSec, restBeepMarkerRef, playConfiguredCountdownBeep)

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
  }, [activeRest, playConfiguredCountdownBeep, playConfiguredDoneBeep])

  useEffect(() => {
    if (!activeSecondsTimer) return

    maybePlayTimerDoneBeep(activeSecondsTimer.taskKey, activeSecondsTimer.remainingSec, secondsBeepMarkerRef, playConfiguredDoneBeep)
    if (activeSecondsTimer.remainingSec <= 0) return

    maybePlayCountdownBeep(activeSecondsTimer.taskKey, activeSecondsTimer.remainingSec, secondsBeepMarkerRef, playConfiguredCountdownBeep)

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
  }, [activeSecondsTimer, playConfiguredCountdownBeep, playConfiguredDoneBeep])

  useEffect(() => {
    if (!activeDurationTimer) return

    maybePlayTimerDoneBeep(activeDurationTimer.taskKey, activeDurationTimer.remainingSec, durationBeepMarkerRef, playConfiguredDoneBeep)
    if (activeDurationTimer.remainingSec <= 0) return

    maybePlayCountdownBeep(activeDurationTimer.taskKey, activeDurationTimer.remainingSec, durationBeepMarkerRef, playConfiguredCountdownBeep)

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
  }, [activeDurationTimer, playConfiguredCountdownBeep, playConfiguredDoneBeep])

  const sortedBlocks = session.plan.blocks.map((block) => ({ ...block, items: [...block.items].sort((left, right) => left.order - right.order) }))
  const allTasks = sortedBlocks.flatMap((block) => block.items.flatMap((item) => buildTasks(item)))
  const globalNextTaskKey = allTasks.find((task) => !mergeEntry(task, progress[task.key]).done)?.key
  const completedTasks = allTasks.filter((task) => mergeEntry(task, progress[task.key]).done).length
  const remainingTasks = allTasks.length - completedTasks
  const completionRate = allTasks.length ? Math.round((completedTasks / allTasks.length) * 100) : 0
  const startedAtText = formatKstDateTime(session.startedAt || session.createdAt)
  const elapsedText = formatElapsedTime(session.startedAt || session.createdAt, new Date(elapsedNow).toISOString())
  const savedGuide = selectedExercise ? exerciseLibrary[normalizeExerciseName(selectedExercise.name)] : undefined
  const selectedGuide = selectedExercise ? (savedGuide ?? buildDynamicGuide(selectedExercise.name, selectedExercise.loadType)) : null
  const selectedImageUrl = selectedGuide?.imageUrl ?? ''
  const selectedImageFullUrl = selectedGuide?.imageFullUrl ?? selectedGuide?.imageUrl ?? ''
  const selectedImageLinkUrl = selectedGuide?.imageLinkUrl ?? ''
  const selectedVideoUrl = selectedGuide?.videoUrl ?? ''
  const visibleImageCandidates = imageCandidates.slice(imageCandidatePage * 3, imageCandidatePage * 3 + 3)
  const hasPrevImageCandidates = imageCandidatePage > 0
  const hasNextImageCandidates = (imageCandidatePage + 1) * 3 < imageCandidates.length

  useEffect(() => {
    if (!selectedExercise) {
      return
    }

    if (selectedImageUrl) {
      return
    }

    let cancelled = false

    fetch(`/api/naver-images?q=${encodeURIComponent(selectedExercise.name)}`)
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(`naver images ${response.status}`)
        }
        return response.json() as Promise<{ candidates?: ExerciseImageCandidate[] }>
      })
      .then((payload) => {
        if (cancelled) return
        const candidates = payload.candidates ?? []
        setImageCandidates(candidates)
        setImageCandidatePage(0)
        if (!candidates.length) {
          setImageError('이미지를 찾지 못했습니다.')
        }
        setImageLoading(false)
      })
      .catch(() => {
        setImageError('이미지를 불러오지 못했습니다.')
        setImageCandidates([])
        setImageCandidatePage(0)
        setImageLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [selectedExercise, selectedImageUrl])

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

  const openExerciseGuide = (item: WorkoutItem) => {
    const guide = exerciseLibrary[normalizeExerciseName(item.exercise)]
    setSelectedExercise({ name: item.exercise, loadType: item.loadType })
    setGuideEditMode(false)
    setImageLoading(!guide?.imageUrl)
    setImageError('')
    setImageCandidates([])
    setImageCandidatePage(0)
    setGuideDraft(toGuideDraft(item.exercise, guide ?? buildDynamicGuide(item.exercise, item.loadType)))
  }

  const closeExerciseGuide = () => {
    setSelectedExercise(null)
    setGuideEditMode(false)
    setImageLoading(false)
    setImageError('')
    setImageCandidates([])
    setImageCandidatePage(0)
    setImageViewerUrl('')
    setGuideDraft({ target: '', summary: '', cues: '', mistakes: '', caution: '' })
  }

  const handleGuideDraftChange = (field: keyof ExerciseGuideDraft, value: string) => {
    setGuideDraft((current) => {
      const nextDraft = { ...current, [field]: value }

      if (selectedExercise) {
        const nextGuide = draftToGuide(selectedExercise.name, nextDraft)
        setExerciseLibrary((currentLibrary) => ({
          ...currentLibrary,
          [normalizeExerciseName(selectedExercise.name)]: nextGuide,
        }))
      }

      return nextDraft
    })
  }

  const regenerateExerciseGuide = () => {
    if (!selectedExercise) return

    const nextGuide = buildDynamicGuide(selectedExercise.name, selectedExercise.loadType)
    setImageError('')
    setImageCandidates([])
    setImageCandidatePage(0)
    setImageLoading(true)
    setGuideEditMode(false)
    setExerciseLibrary((current) => ({
      ...current,
      [normalizeExerciseName(selectedExercise.name)]: nextGuide,
    }))
    setGuideDraft(toGuideDraft(selectedExercise.name, nextGuide))
  }

  const pickExerciseImage = (candidate: ExerciseImageCandidate) => {
    if (!selectedExercise) return

    setExerciseLibrary((current) => {
      const currentGuide = current[normalizeExerciseName(selectedExercise.name)] ?? buildDynamicGuide(selectedExercise.name, selectedExercise.loadType)
      return {
        ...current,
        [normalizeExerciseName(selectedExercise.name)]: {
          ...currentGuide,
          imageUrl: candidate.thumbUrl,
          imageFullUrl: candidate.thumbUrl,
          imageLinkUrl: candidate.sourceUrl,
        },
      }
    })
    setImageCandidates([])
    setImageCandidatePage(0)
    setImageError('')
    setImageLoading(false)
  }

  const handleTaskToggle = (task: PlannerTask, item: WorkoutItem, tasks: PlannerTask[], checked: boolean) => {
    setField(task, 'done', checked)
    const itemKey = getItemKey(item)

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
      ensurePlannerAudioContext()
      setActiveRest({
        itemKey,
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
    ensurePlannerAudioContext()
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
    ensurePlannerAudioContext()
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

  const handleSoundTest = () => {
    if (isSoundTesting || soundLevel === 'off') return

    ensurePlannerAudioContext()
    setIsSoundTesting(true)

    soundTestTimeoutsRef.current.forEach((timeoutId) => window.clearTimeout(timeoutId))
    soundTestTimeoutsRef.current = [
      window.setTimeout(() => playConfiguredCountdownBeep(), 0),
      window.setTimeout(() => playConfiguredCountdownBeep(), 700),
      window.setTimeout(() => playConfiguredCountdownBeep(), 1400),
      window.setTimeout(() => playConfiguredDoneBeep(), 2100),
      window.setTimeout(() => {
        setIsSoundTesting(false)
        soundTestTimeoutsRef.current = []
      }, 2600),
    ]
  }

  const wakeLockLabel =
    !keepScreenAwake
      ? '화면 안꺼짐 꺼짐'
      : wakeLockStatus === 'active'
      ? '화면 안꺼짐 켜짐'
      : wakeLockStatus === 'unsupported'
        ? '화면 안꺼짐 미지원'
        : wakeLockStatus === 'error'
          ? '화면 안꺼짐 실패'
          : '화면 안꺼짐 확인중'

  return (
    <main className="pt-page-shell pt-run-shell">
      <section className="pt-hero-card">
        <div className="pt-top-handle"><button type="button" className="ghost" onClick={onHome}>메인으로</button></div>
        <p className="pt-eyebrow">PT Planner</p>
        <h1>{session.plan.title}</h1>
        <p className="pt-hero-copy">오늘 운동 계획을 보면서 한 세트씩 체크하세요. 완료한 세트 아래에서 휴식 시간을 확인하고, 강조된 다음 세트로 이어서 진행하면 됩니다.</p>
      </section>

      <section className="pt-panel pt-board-panel">
        <div className="pt-board-sticky">
          <div className="pt-panel-heading">
            <div><p className="pt-panel-kicker">운동 진행</p><h2>{session.plan.date}</h2></div>
            <div className="pt-panel-tools">
              {session.plan.focus?.length ? <p className="pt-chip-row">{session.plan.focus.join(' / ')}</p> : null}
              <div className="pt-setting-group">
                <span className={`pt-status-chip is-${keepScreenAwake ? wakeLockStatus : 'idle'}`}>{wakeLockLabel}</span>
                <button type="button" className={`secondary${keepScreenAwake ? ' is-selected' : ''}`} onClick={() => setKeepScreenAwake((current) => !current)}>
                  {keepScreenAwake ? '끄기' : '켜기'}
                </button>
              </div>
              <div className="pt-setting-group">
                <span className="pt-setting-label">소리</span>
                <div className="pt-segmented-control">
                  <button type="button" className={`secondary${soundLevel === 'off' ? ' is-selected' : ''}`} onClick={() => setSoundLevel('off')}>무음</button>
                  <button type="button" className={`secondary${soundLevel === 'medium' ? ' is-selected' : ''}`} onClick={() => setSoundLevel('medium')}>중간</button>
                  <button type="button" className={`secondary${soundLevel === 'loud' ? ' is-selected' : ''}`} onClick={() => setSoundLevel('loud')}>크게</button>
                </div>
              </div>
              <button type="button" className="secondary" onClick={handleSoundTest} disabled={isSoundTesting || soundLevel === 'off'}>
                {isSoundTesting ? '테스트 중...' : '소리 테스트'}
              </button>
            </div>
          </div>
          <p className="pt-panel-help">체크박스 옆 입력칸은 실제 수행 기록입니다. 기본으로 목표값이 들어가 있으니, 실제로 다르게 했을 때만 바꾸면 됩니다.</p>
          <div className="pt-summary-grid">
            <article className="pt-summary-card"><span>전체</span><strong>{allTasks.length}</strong></article>
            <article className="pt-summary-card"><span>완료</span><strong>{completedTasks}</strong></article>
            <article className="pt-summary-card"><span>남음</span><strong>{remainingTasks}</strong></article>
            <article className="pt-summary-card"><span>진행률</span><strong>{completionRate}%</strong></article>
            <article className="pt-summary-card"><span>시작</span><strong>{startedAtText.slice(11)}</strong></article>
            <article className="pt-summary-card"><span>운동시간</span><strong>{elapsedText}</strong></article>
          </div>
        </div>
        {session.plan.notes ? <p className="pt-plan-note">주의: {session.plan.notes}</p> : null}
        <div className="pt-block-list">
          {sortedBlocks.map((block) => (
            <section key={`${block.type}-${block.name}`} className="pt-block-card">
              <div className="pt-block-header"><p>{block.type}</p><h3>{block.name}</h3></div>
              <div className="pt-exercise-list">
                {block.items.map((item) => {
                  const tasks = buildTasks(item)
                  const itemKey = getItemKey(item)
                  const doneCount = tasks.filter((task) => mergeEntry(task, progress[task.key]).done).length
                  const cardStateClass = doneCount === 0 ? ' is-idle' : doneCount === tasks.length ? ' is-complete' : ' is-active'
                  return (
                    <article key={itemKey} className={`pt-exercise-card${cardStateClass}`}>
                      <div className="pt-exercise-head">
                        <div>
                          <p className="pt-order">#{item.order}</p>
                          <button type="button" className="pt-exercise-name" onClick={() => openExerciseGuide(item)}>
                            <h4>{item.exercise}</h4>
                          </button>
                        </div>
                        <div className="pt-exercise-meta"><span>{doneCount}/{tasks.length} 완료</span>{typeof item.restSec === 'number' ? <span>세트 휴식 {item.restSec}초</span> : null}{typeof item.transitionRestSec === 'number' ? <span>운동 간 휴식 {item.transitionRestSec}초</span> : null}</div>
                      </div>
                      {item.notes ? <p className="pt-exercise-note">{item.notes}</p> : null}
                      <div className="pt-task-list">
                        {tasks.map((task) => {
                          const entry = mergeEntry(task, progress[task.key])
                          const showRest = activeRest?.itemKey === itemKey && activeRest.taskKey === task.key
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
                                    {task.inputs.includes('actualIncline') ? <TaskField label={"\uACBD\uC0AC\uB3C4"}><input type="number" inputMode="decimal" placeholder={"\uC2E4\uC81C \uACBD\uC0AC\uB3C4"} value={entry.actualIncline} onChange={(event) => setField(task, "actualIncline", event.target.value)} /></TaskField> : null}
                                  </div>
                                ) : task.inputs.includes('actualSeconds') ? (
                                  <div className="pt-task-inputs">
                                    <TaskField label={"\uC2DC\uAC04(\uCD08)"}><div className="pt-timer-control"><input type="number" inputMode="numeric" placeholder={"\uC2E4\uC81C \uCD08"} value={entry.actualSeconds} onChange={(event) => setField(task, "actualSeconds", event.target.value)} /><button type="button" className="secondary" onClick={() => handleSecondsTimer(task, entry)}>{activeSecondsTimer?.taskKey === task.key ? "\uC815\uC9C0" : "\uC2DC\uC791"}</button></div></TaskField>
                                  </div>
                                ) : task.inputs.includes('actualDurationMin') ? (
                                  <div className="pt-task-inputs">
                                    <TaskField label={"\uC2DC\uAC04(\uBD84)"}><div className="pt-timer-control"><input type="number" inputMode="numeric" placeholder={"\uC2E4\uC81C \uBD84"} value={entry.actualDurationMin} onChange={(event) => setField(task, "actualDurationMin", event.target.value)} /><button type="button" className="secondary" onClick={() => handleDurationTimer(task, entry)}>{activeDurationTimer?.taskKey === task.key ? "\uC815\uC9C0" : "\uC2DC\uC791"}</button>{activeDurationTimer?.taskKey === task.key ? <span className="pt-inline-timer">{`${String(Math.floor(activeDurationTimer.remainingSec / 60)).padStart(2, "0")}:${String(activeDurationTimer.remainingSec % 60).padStart(2, "0")}`}</span> : null}</div></TaskField>
                                    {task.inputs.includes('actualIncline') ? <TaskField label={"\uACBD\uC0AC\uB3C4"}><input type="number" inputMode="decimal" placeholder={"\uC2E4\uC81C \uACBD\uC0AC\uB3C4"} value={entry.actualIncline} onChange={(event) => setField(task, "actualIncline", event.target.value)} /></TaskField> : null}
                                  </div>
                                ) : task.inputs.includes('actualDistanceKm') ? (
                                  <div className="pt-task-inputs">
                                    <TaskField label={"\uAC70\uB9AC(km)"}><input type="number" inputMode="decimal" placeholder={"\uC2E4\uC81C km"} value={entry.actualDistanceKm} onChange={(event) => setField(task, "actualDistanceKm", event.target.value)} /></TaskField>
                                    {task.inputs.includes('actualIncline') ? <TaskField label={"\uACBD\uC0AC\uB3C4"}><input type="number" inputMode="decimal" placeholder={"\uC2E4\uC81C \uACBD\uC0AC\uB3C4"} value={entry.actualIncline} onChange={(event) => setField(task, "actualIncline", event.target.value)} /></TaskField> : null}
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
      {selectedExercise && selectedGuide ? (
        <ExerciseGuideSheet
          exerciseName={selectedExercise.name}
          guide={selectedGuide}
          imageUrl={selectedImageUrl}
          imageFullUrl={selectedImageFullUrl}
          imageLinkUrl={selectedImageLinkUrl}
          videoUrl={selectedVideoUrl}
          isDynamicFallback={!savedGuide}
          imageLoading={imageLoading}
          imageError={imageError}
          imageCandidates={visibleImageCandidates}
          hasPrevImageCandidates={hasPrevImageCandidates}
          hasNextImageCandidates={hasNextImageCandidates}
          draft={guideDraft}
          editMode={guideEditMode}
          onClose={closeExerciseGuide}
          onEdit={setGuideEditMode}
          onDraftChange={handleGuideDraftChange}
          onRegenerate={regenerateExerciseGuide}
          onPickImage={pickExerciseImage}
          onOpenImage={setImageViewerUrl}
          onPrevImageCandidates={() => setImageCandidatePage((current) => Math.max(0, current - 1))}
          onNextImageCandidates={() => setImageCandidatePage((current) => current + 1)}
        />
      ) : null}
      {imageViewerUrl ? (
        <div className="pt-guide-overlay" onClick={() => setImageViewerUrl('')} role="presentation">
          <div className="pt-guide-image-viewer" onClick={() => setImageViewerUrl('')}>
            <img src={buildProxyImageUrl(imageViewerUrl)} alt="운동 전체 이미지" />
          </div>
        </div>
      ) : null}
    </main>
  )
}
function ResultPage({ session, onBack, onHome }: { session: SessionPayload; onBack: () => void; onHome: () => void }) {
  const progress = useMemo(() => loadProgress(session.id), [session.id])
  const taskComments = useMemo(() => loadTaskComments(session.id), [session.id])
  const resultText = useMemo(() => buildResultText(session, progress, taskComments), [progress, session, taskComments])
  const [copyStatus, setCopyStatus] = useState('')
  const startedAtText = formatKstDateTime(session.startedAt || session.createdAt)
  const finishedAtText = formatKstDateTime(session.finishedAt)
  const elapsedText = formatElapsedTime(session.startedAt || session.createdAt, session.finishedAt)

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
        <p className="pt-panel-help">시작 시간 {startedAtText}</p>
        <p className="pt-panel-help">종료 시간 {finishedAtText}</p>
        <p className="pt-panel-help">운동시간 {elapsedText}</p>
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
          <figure className="pt-help-shot"><img src="/usage-assets/workout-run-screen.png" alt="운동 진행 화면 예시" /><figcaption>운동 시작을 누르면 이 화면에서 진행 상황을 보면서 바로 체크할 수 있습니다.</figcaption></figure>
          <div className="pt-help-item"><strong>세트 체크</strong><span>완료한 세트부터 차례대로 체크합니다.</span></div>
          <div className="pt-help-item"><strong>실제 수행값 수정</strong><span>목표와 다르게 했을 때만 회수, 중량, 시간을 수정합니다. 시간 기반 운동도 같은 자리에서 바로 체크할 수 있습니다.</span></div>
          <div className="pt-help-item"><strong>코멘트 기록</strong><span>세트마다 코멘트를 남길 수 있어서, 운동 중 느낀 점이나 다음에 볼 피드백을 같이 기록할 수 있습니다.</span></div>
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
  const session = readSession(sessionId)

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
    const startedAt = new Date().toISOString()
    const nextSessionId = `session-${getNowMs()}-${Math.random().toString(36).slice(2, 8)}`
    const payload: SessionPayload = {
      id: nextSessionId,
      yamlText,
      plan: validation.plan,
      createdAt: startedAt,
      startedAt,
    }

    localStorage.setItem(getSessionStorageKey(nextSessionId), JSON.stringify(payload))
    localStorage.removeItem(getProgressStorageKey(nextSessionId))
    localStorage.removeItem(getTaskCommentStorageKey(nextSessionId))

    replaceView('run', nextSessionId)
    setSessionId(nextSessionId)
    setViewMode('run')
  }

  const returnToMain = (options?: { clearDraft?: boolean }) => {
    replaceView('edit')
    setSessionId(null)
    setViewMode('edit')

    if (options?.clearDraft) {
      setYamlText('')
      setCopyStatus('')
      localStorage.removeItem(DRAFT_STORAGE_KEY)
    }
  }

  if (viewMode === 'help') {
    return (
      <HelpPage
        onHome={() => returnToMain()}
      />
    )
  }

  if ((viewMode === 'run' || viewMode === 'result') && session) {
    if (viewMode === 'run') {
      return (
        <PlanRunner
          session={session}
          onHome={() => returnToMain()}
          onFinish={() => {
            const nextSession: SessionPayload = {
              ...session,
              finishedAt: new Date().toISOString(),
            }
            localStorage.setItem(getSessionStorageKey(session.id), JSON.stringify(nextSession))
            replaceView('result', session.id)
            setViewMode('result')
          }}
        />
      )
    }

    return (
      <ResultPage
        session={session}
        onHome={() => returnToMain()}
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










































