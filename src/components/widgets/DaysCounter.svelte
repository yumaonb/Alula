<!-- DaysCounter.svelte — 数据统计卡片（入站天数 / 经验积累 / 项目数量）
     用法：<DaysCounter client:load />（首页 / 关于页） -->
<script lang="ts">
  import { onMount } from 'svelte';
  import { fetchRepoCount } from '../../assets/js/data/github';
  import { daysCounterConfig } from '../../data/dayscounter';

  interface Props {
    desktopOnly?: boolean;
  }

  let { desktopOnly = false }: Props = $props();

  const { label, startDate } = daysCounterConfig;

  let ready = $state(false);
  let days = $state<number | null>(0);
  let projectsCount = $state(0);
  let projectsLoaded = $state(false);
  // 拉取失败时显示占位，别把「拿不到」渲染成 0 个项目
  let projectsFailed = $state(false);
  let midnightTimer: ReturnType<typeof setTimeout> | null = null;
  let isActive = false;
  let activeRun = 0;
  let projectsController: AbortController | null = null;

  /** 起始日按本地日历日算，天数走自然日差：不受时区把 UTC 零点挪成前一天/后一天影响 */
  function computeDays(): number | null {
    // 格式错不能当成 0 天：那会让卡片显示「0天」，看着像统计坏了却没有任何提示
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
      console.error('[DaysCounter] startDate 必须写成 YYYY-MM-DD：', startDate);
      return null;
    }
    const [y, m, d] = startDate.split('-').map(Number);
    const start = new Date(y, m - 1, d);
    if (Number.isNaN(start.getTime())) {
      console.error('[DaysCounter] startDate 不是有效日期：', startDate);
      return null;
    }
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return Math.round((today.getTime() - start.getTime()) / (1000 * 60 * 60 * 24));
  }

  let yearsLabel = $derived.by(() => {
    if (days === null) return '—';
    const y = Math.floor(days / 365);
    return days % 365 > 0 ? `${y}年+` : `${y}年`;
  });

  function scheduleMidnightRefresh(): void {
    if (!isActive) return;
    const now = new Date();
    const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0);
    midnightTimer = setTimeout(() => {
      midnightTimer = null;
      if (!isActive) return;
      days = computeDays();
      scheduleMidnightRefresh();
    }, nextMidnight.getTime() - now.getTime());
  }

  function isCurrentRun(run: number): boolean {
    return isActive && activeRun === run;
  }

  async function loadProjects(run: number, controller: AbortController): Promise<void> {
    try {
      const count = await fetchRepoCount(controller.signal);
      if (!isCurrentRun(run)) return;
      projectsCount = count;
    } catch (err) {
      if (!isCurrentRun(run) || controller.signal.aborted) return;
      projectsFailed = true;
      console.error('[DaysCounter] 仓库数量拉取失败', err);
    } finally {
      if (isCurrentRun(run)) {
        projectsLoaded = true;
        projectsController = null;
      }
    }
  }

  function startCounter(): void {
    if (isActive) return;
    isActive = true;
    activeRun += 1;
    days = computeDays();
    ready = true;
    scheduleMidnightRefresh();
    if (!projectsLoaded) {
      const controller = new AbortController();
      projectsController = controller;
      void loadProjects(activeRun, controller);
    }
  }

  function stopCounter(): void {
    if (!isActive) return;
    isActive = false;
    activeRun += 1;
    if (midnightTimer !== null) clearTimeout(midnightTimer);
    midnightTimer = null;
    projectsController?.abort();
    projectsController = null;
  }

  onMount(() => {
    if (!desktopOnly) {
      startCounter();
      return stopCounter;
    }

    // 与首页 index.astro 的 max-width: 827px 隐藏断点互补。
    const desktopQuery = window.matchMedia('(min-width: 828px)');
    const onDesktopChange = (): void => {
      if (desktopQuery.matches) startCounter();
      else stopCounter();
    };
    desktopQuery.addEventListener('change', onDesktopChange);
    onDesktopChange();

    return () => {
      desktopQuery.removeEventListener('change', onDesktopChange);
      stopCounter();
    };
  });
</script>

<div class="stats-row">
  <div class="stat-card glass">
    <span class="stat-label">{label}</span>
    {#if ready}
      <span class="stat-value">{days === null ? '—' : `${days}天`}</span>
    {:else}
      <span class="stat-value">
        <span
          class="skeleton"
          style="display:inline-block;width:60px;height:1em;vertical-align:middle"
        ></span>
      </span>
    {/if}
  </div>
  <div class="stat-card glass">
    <span class="stat-label">经验积累</span>
    {#if ready}
      <span class="stat-value">{yearsLabel}</span>
    {:else}
      <span class="stat-value">
        <span
          class="skeleton"
          style="display:inline-block;width:48px;height:1em;vertical-align:middle"
        ></span>
      </span>
    {/if}
  </div>
  <div class="stat-card glass">
    <span class="stat-label">项目数量</span>
    {#if projectsLoaded}
      <span class="stat-value">{projectsFailed ? '—' : `${projectsCount}个`}</span>
    {:else}
      <span class="stat-value">
        <span
          class="skeleton"
          style="display:inline-block;width:36px;height:1em;vertical-align:middle"
        ></span>
      </span>
    {/if}
  </div>
</div>

<style>
  .stats-row {
    display: flex;
    gap: var(--card-gap);
    width: 100%;
  }

  .stat-card {
    flex: 1;
    padding: 16px 8px;
    text-align: center;
    border-radius: var(--radius);
  }

  .stat-label {
    display: block;
    font-size: 0.72rem;
    color: var(--ink);
    margin-bottom: 6px;
    white-space: nowrap;
  }

  .stat-value {
    display: block;
    font-size: 1.35rem;
    font-weight: 700;
    color: var(--white);
    line-height: 1.3;
  }
</style>
