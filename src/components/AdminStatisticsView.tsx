import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  ArrowLeft,
  RefreshCw,
  Download,
  Search,
  X,
  AlertCircle,
  TrendingUp,
  TrendingDown,
  Minus,
  Filter,
  ChevronDown,
  BarChart3,
} from 'lucide-react';
import { CondominioItem } from '../types';
import { AdminUserItem } from '../lib/userProfileService';
import {
  AdminStatisticsDataset,
  StatsPeriodKey,
  OPERATOR_CHART_PALETTE,
  fetchAdminStatisticsDataset,
  getPeriodBounds,
  getOrigemLabel,
  resolveOperatorIdentity,
  exportLaunchesCsv,
} from '../lib/adminStatisticsService';
import {
  TimelineBarChart,
  TimelineBucket,
  OperatorDonutChart,
  DonutSlice,
  HourlyActivityChart,
  WeekdayDistributionChart,
} from './AdminStatsCharts';
import { isTestCondominio888, normalizeSearchText } from '../lib/stringUtils';

interface AdminStatisticsViewProps {
  condominios: CondominioItem[];
  onBack: () => void;
  cachedDataset: AdminStatisticsDataset | null;
  onDatasetLoaded: (dataset: AdminStatisticsDataset) => void;
}

type StatsTab = 'lancamentos' | 'modulos' | 'usuarios';
type Granularity = 'day' | 'week' | 'month';

const PERIOD_OPTIONS: Array<{ key: StatsPeriodKey; label: string }> = [
  { key: '7d', label: '7 dias' },
  { key: '30d', label: '30 dias' },
  { key: 'this_month', label: 'Mês atual' },
  { key: '90d', label: '90 dias' },
  { key: '12m', label: '12 meses' },
  { key: 'all', label: 'Tudo' },
];

const WEEKDAY_FULL = [
  'Domingo',
  'Segunda-feira',
  'Terça-feira',
  'Quarta-feira',
  'Quinta-feira',
  'Sexta-feira',
  'Sábado',
];

const MONTH_SHORT = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

function formatCurrencyBrl(value: number): string {
  return value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function formatDateTimePtBr(iso: string | null | undefined): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '—';
  return dt.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatRelativeTimePtBr(iso: string | null | undefined): string {
  if (!iso) return 'Nunca';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '—';
  const diffMs = Date.now() - dt.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return 'agora';
  if (diffMin < 60) return `há ${diffMin} min`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `há ${diffHours}h`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) return 'ontem';
  if (diffDays < 30) return `há ${diffDays} dias`;
  const diffMonths = Math.floor(diffDays / 30);
  return diffMonths === 1 ? 'há 1 mês' : `há ${diffMonths} meses`;
}

function toLocalDateKey(dt: Date): string {
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
    dt.getDate()
  ).padStart(2, '0')}`;
}

function toWeekStartDate(dt: Date): Date {
  const d = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate());
  const day = d.getDay(); // 0=Dom..6=Sab
  const diff = day === 0 ? -6 : 1 - day; // Segunda-feira como início da semana
  d.setDate(d.getDate() + diff);
  return d;
}

function toMonthKey(dt: Date): string {
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
}

function formatMonthKeyLabel(key: string): string {
  const [y, m] = key.split('-');
  const idx = Number(m) - 1;
  if (idx >= 0 && idx < 12) {
    return `${MONTH_SHORT[idx]}/${String(y).slice(-2)}`;
  }
  return key;
}

function formatDeltaPercent(current: number, previous: number | null): {
  text: string;
  direction: 'up' | 'down' | 'flat' | 'none';
} {
  if (previous === null) return { text: '', direction: 'none' };
  if (previous === 0 && current === 0) return { text: '0% vs. anterior', direction: 'flat' };
  if (previous === 0) return { text: '+100% vs. anterior', direction: 'up' };
  const pct = ((current - previous) / previous) * 100;
  if (Math.abs(pct) < 0.5) return { text: 'Estável vs. anterior', direction: 'flat' };
  const sign = pct > 0 ? '+' : '';
  return {
    text: `${sign}${pct.toFixed(0)}% vs. anterior`,
    direction: pct > 0 ? 'up' : 'down',
  };
}

export const AdminStatisticsView: React.FC<AdminStatisticsViewProps> = ({
  condominios,
  onBack,
  cachedDataset,
  onDatasetLoaded,
}) => {
  const [dataset, setDataset] = useState<AdminStatisticsDataset | null>(cachedDataset);
  const [loading, setLoading] = useState<boolean>(!cachedDataset);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<StatsTab>('lancamentos');
  const [period, setPeriod] = useState<StatsPeriodKey>('30d');
  const [granularity, setGranularity] = useState<Granularity>('day');
  const [stackedTimeline, setStackedTimeline] = useState<boolean>(true);
  const [rhythmMode, setRhythmMode] = useState<'hour' | 'weekday'>('hour');
  const [breakdownMode, setBreakdownMode] = useState<'condos' | 'origens'>('condos');

  // Filtros cruzados
  const [selectedOperatorKey, setSelectedOperatorKey] = useState<string | null>(null);
  const [selectedCondominioId, setSelectedCondominioId] = useState<string | null>(null);

  // Busca e paginação na tabela de lançamentos recentes
  const [recentSearch, setRecentSearch] = useState<string>('');
  const [recentVisibleCount, setRecentVisibleCount] = useState<number>(25);

  const loadStatistics = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const data = await fetchAdminStatisticsDataset();
      setDataset(data);
      onDatasetLoaded(data);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Não foi possível carregar as estatísticas do sistema.');
    } finally {
      setLoading(false);
    }
  }, [onDatasetLoaded]);

  useEffect(() => {
    if (!cachedDataset) {
      void loadStatistics();
    }
  }, [cachedDataset, loadStatistics]);

  // Ajusta granularidade padrão de forma inteligente ao trocar de período
  const handleSelectPeriod = (next: StatsPeriodKey) => {
    setPeriod(next);
    if (next === '7d' || next === '30d' || next === 'this_month') {
      setGranularity('day');
    } else if (next === '90d') {
      setGranularity('week');
    } else {
      setGranularity('month');
    }
  };

  // Mapas auxiliares de condomínios e usuários
  const condominioNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of condominios || []) {
      if (c && c.id) map.set(String(c.id).trim(), c.nome || `Condomínio #${c.id}`);
    }
    return map;
  }, [condominios]);

  const officialCondosCount = useMemo(
    () =>
      (condominios || []).filter((c) => c && c.id && c.id !== '-1' && !isTestCondominio888(c))
        .length,
    [condominios]
  );

  const { usersById, usersByEmail } = useMemo(() => {
    const byId = new Map<string, AdminUserItem>();
    const byEmail = new Map<string, AdminUserItem>();
    for (const u of dataset?.users || []) {
      if (u.user_id) byId.set(u.user_id, u);
      if (u.email) byEmail.set(u.email.trim().toLowerCase(), u);
    }
    return { usersById: byId, usersByEmail: byEmail };
  }, [dataset?.users]);

  // Enriquecimento de todos os lançamentos com identidade resolvida e nome do condomínio
  const enrichedLaunches = useMemo(() => {
    if (!dataset) return [];
    return dataset.launches.map((item) => {
      const identity = resolveOperatorIdentity(
        {
          userId: item.criado_por_user_id,
          email: item.criado_por_email,
          nome: item.criado_por_nome,
        },
        usersById,
        usersByEmail,
        dataset.teamNamesById
      );
      const createdDate = new Date(item.created_at);
      const condName =
        condominioNameById.get(item.id_condominio) || `Condomínio #${item.id_condominio}`;
      return {
        ...item,
        createdDate,
        operatorKey: identity.key,
        operatorName: identity.name,
        operatorEmail: identity.email,
        operatorUserId: identity.userId,
        condominioNome: condName,
        origemLabel: getOrigemLabel(item.origem),
      };
    });
  }, [dataset, usersById, usersByEmail, condominioNameById]);

  // Cores consistentes por operador baseadas no volume histórico total
  const operatorColorMap = useMemo(() => {
    const counts = new Map<string, number>();
    for (const l of enrichedLaunches) {
      counts.set(l.operatorKey, (counts.get(l.operatorKey) || 0) + 1);
    }
    const sortedKeys = Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([k]) => k);
    const map = new Map<string, string>();
    sortedKeys.forEach((k, idx) => {
      map.set(k, OPERATOR_CHART_PALETTE[idx % OPERATOR_CHART_PALETTE.length]);
    });
    return map;
  }, [enrichedLaunches]);

  const periodBounds = useMemo(() => getPeriodBounds(period), [period]);

  // Lançamentos no período (antes dos filtros cruzados por operador/condomínio)
  const periodLaunchesAll = useMemo(() => {
    return enrichedLaunches.filter((l) => {
      if (Number.isNaN(l.createdDate.getTime())) return false;
      if (periodBounds.start && l.createdDate < periodBounds.start) return false;
      if (l.createdDate > periodBounds.end) return false;
      return true;
    });
  }, [enrichedLaunches, periodBounds]);

  // Lançamentos no período anterior para cálculo de variação
  const prevPeriodLaunchesCount = useMemo(() => {
    if (!periodBounds.prevStart || !periodBounds.prevEnd) return null;
    return enrichedLaunches.filter((l) => {
      if (Number.isNaN(l.createdDate.getTime())) return false;
      if (l.createdDate < periodBounds.prevStart! || l.createdDate > periodBounds.prevEnd!) {
        return false;
      }
      if (selectedOperatorKey && l.operatorKey !== selectedOperatorKey) return false;
      if (selectedCondominioId && l.id_condominio !== selectedCondominioId) return false;
      return true;
    }).length;
  }, [enrichedLaunches, periodBounds, selectedOperatorKey, selectedCondominioId]);

  // Lançamentos filtrados (período + operador/condomínio selecionados)
  const filteredLaunches = useMemo(() => {
    return periodLaunchesAll.filter((l) => {
      if (selectedOperatorKey && l.operatorKey !== selectedOperatorKey) return false;
      if (selectedCondominioId && l.id_condominio !== selectedCondominioId) return false;
      return true;
    });
  }, [periodLaunchesAll, selectedOperatorKey, selectedCondominioId]);

  // Estatísticas agregadas por operador (no período, respeitando filtro de condomínio se ativo)
  const operatorStats = useMemo(() => {
    const base = selectedCondominioId
      ? periodLaunchesAll.filter((l) => l.id_condominio === selectedCondominioId)
      : periodLaunchesAll;

    const map = new Map<
      string,
      {
        key: string;
        name: string;
        email: string | null;
        userId: string | null;
        color: string;
        count: number;
        condos: Set<string>;
        activeDays: Set<string>;
        origens: Map<string, number>;
        lastLaunchAt: string | null;
        lastSignInAt: string | null;
      }
    >();

    for (const l of base) {
      let entry = map.get(l.operatorKey);
      if (!entry) {
        const matchedUser =
          (l.operatorUserId ? usersById.get(l.operatorUserId) : undefined) ||
          (l.operatorEmail ? usersByEmail.get(l.operatorEmail) : undefined);
        entry = {
          key: l.operatorKey,
          name: l.operatorName,
          email: l.operatorEmail,
          userId: l.operatorUserId,
          color: operatorColorMap.get(l.operatorKey) || OPERATOR_CHART_PALETTE[0],
          count: 0,
          condos: new Set(),
          activeDays: new Set(),
          origens: new Map(),
          lastLaunchAt: null,
          lastSignInAt: matchedUser?.last_sign_in_at || null,
        };
        map.set(l.operatorKey, entry);
      }
      entry.count += 1;
      if (l.id_condominio) entry.condos.add(l.id_condominio);
      entry.activeDays.add(toLocalDateKey(l.createdDate));
      entry.origens.set(l.origemLabel, (entry.origens.get(l.origemLabel) || 0) + 1);
      if (!entry.lastLaunchAt || l.created_at > entry.lastLaunchAt) {
        entry.lastLaunchAt = l.created_at;
      }
    }

    const total = base.length;
    return Array.from(map.values())
      .map((item) => {
        const topOrigem = Array.from(item.origens.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] || '—';
        return {
          ...item,
          condosCount: item.condos.size,
          activeDaysCount: item.activeDays.size,
          avgPerActiveDay: item.activeDays.size > 0 ? item.count / item.activeDays.size : 0,
          sharePct: total > 0 ? (item.count / total) * 100 : 0,
          topOrigem,
        };
      })
      .sort((a, b) => b.count - a.count);
  }, [periodLaunchesAll, selectedCondominioId, operatorColorMap, usersById, usersByEmail]);

  const donutSlices: DonutSlice[] = useMemo(
    () =>
      operatorStats.map((op) => ({
        key: op.key,
        label: op.name,
        value: op.count,
        color: op.color,
      })),
    [operatorStats]
  );

  // Buckets temporais (Dia / Semana / Mês) com suporte a empilhamento por operador
  const timelineBuckets: TimelineBucket[] = useMemo(() => {
    if (filteredLaunches.length === 0) return [];

    const bucketMap = new Map<
      string,
      {
        key: string;
        label: string;
        fullLabel: string;
        total: number;
        byOp: Map<string, { label: string; color: string; value: number }>;
      }
    >();

    // Pré-popula intervalo contínuo de datas para evitar lacunas enganosas em 7d/30d/Mês atual
    if (granularity === 'day' && periodBounds.start) {
      const spanDays = Math.round(
        (periodBounds.end.getTime() - periodBounds.start.getTime()) / (24 * 60 * 60 * 1000)
      );
      if (spanDays <= 95) {
        const cursor = new Date(periodBounds.start);
        while (cursor <= periodBounds.end) {
          const k = toLocalDateKey(cursor);
          bucketMap.set(k, {
            key: k,
            label: `${String(cursor.getDate()).padStart(2, '0')}/${String(
              cursor.getMonth() + 1
            ).padStart(2, '0')}`,
            fullLabel: cursor.toLocaleDateString('pt-BR', {
              weekday: 'short',
              day: '2-digit',
              month: 'short',
              year: 'numeric',
            }),
            total: 0,
            byOp: new Map(),
          });
          cursor.setDate(cursor.getDate() + 1);
        }
      }
    }

    for (const l of filteredLaunches) {
      let key: string;
      let label: string;
      let fullLabel: string;

      if (granularity === 'day') {
        key = toLocalDateKey(l.createdDate);
        label = `${String(l.createdDate.getDate()).padStart(2, '0')}/${String(
          l.createdDate.getMonth() + 1
        ).padStart(2, '0')}`;
        fullLabel = l.createdDate.toLocaleDateString('pt-BR', {
          weekday: 'short',
          day: '2-digit',
          month: 'short',
          year: 'numeric',
        });
      } else if (granularity === 'week') {
        const weekStart = toWeekStartDate(l.createdDate);
        const weekEnd = new Date(weekStart);
        weekEnd.setDate(weekEnd.getDate() + 6);
        key = toLocalDateKey(weekStart);
        label = `${String(weekStart.getDate()).padStart(2, '0')}/${String(
          weekStart.getMonth() + 1
        ).padStart(2, '0')}`;
        fullLabel = `Semana ${weekStart.toLocaleDateString('pt-BR', {
          day: '2-digit',
          month: '2-digit',
        })} a ${weekEnd.toLocaleDateString('pt-BR', {
          day: '2-digit',
          month: '2-digit',
          year: 'numeric',
        })}`;
      } else {
        key = toMonthKey(l.createdDate);
        label = formatMonthKeyLabel(key);
        fullLabel = `${MONTH_SHORT[l.createdDate.getMonth()]} de ${l.createdDate.getFullYear()}`;
      }

      let bucket = bucketMap.get(key);
      if (!bucket) {
        bucket = { key, label, fullLabel, total: 0, byOp: new Map() };
        bucketMap.set(key, bucket);
      }

      bucket.total += 1;
      const existingOp = bucket.byOp.get(l.operatorKey);
      if (existingOp) {
        existingOp.value += 1;
      } else {
        bucket.byOp.set(l.operatorKey, {
          label: l.operatorName,
          color: operatorColorMap.get(l.operatorKey) || OPERATOR_CHART_PALETTE[0],
          value: 1,
        });
      }
    }

    return Array.from(bucketMap.values())
      .sort((a, b) => a.key.localeCompare(b.key))
      .map((b) => ({
        key: b.key,
        label: b.label,
        fullLabel: b.fullLabel,
        total: b.total,
        segments: Array.from(b.byOp.entries())
          .map(([k, v]) => ({ key: k, ...v }))
          .sort((a, b) => b.value - a.value),
      }));
  }, [filteredLaunches, granularity, periodBounds, operatorColorMap]);

  // Distribuição por hora (0..23) e por dia da semana (0..6)
  const rhythmStats = useMemo(() => {
    const hours = Array(24).fill(0) as number[];
    const weekdays = Array(7).fill(0) as number[];
    let businessHoursCount = 0;

    for (const l of filteredLaunches) {
      const h = l.createdDate.getHours();
      const w = l.createdDate.getDay();
      hours[h] += 1;
      weekdays[w] += 1;
      if (h >= 8 && h <= 18) businessHoursCount += 1;
    }

    let peakHour = -1;
    let peakHourVal = 0;
    hours.forEach((v, h) => {
      if (v > peakHourVal) {
        peakHourVal = v;
        peakHour = h;
      }
    });

    let peakWeekday = -1;
    let peakWeekdayVal = 0;
    weekdays.forEach((v, w) => {
      if (v > peakWeekdayVal) {
        peakWeekdayVal = v;
        peakWeekday = w;
      }
    });

    return {
      hours,
      weekdays,
      peakHour,
      peakHourVal,
      peakWeekday,
      peakWeekdayVal,
      businessHoursPct:
        filteredLaunches.length > 0 ? (businessHoursCount / filteredLaunches.length) * 100 : 0,
    };
  }, [filteredLaunches]);

  // Top condomínios e origens
  const condoRanking = useMemo(() => {
    const map = new Map<string, { id: string; nome: string; count: number; operators: Set<string> }>();
    for (const l of filteredLaunches) {
      let item = map.get(l.id_condominio);
      if (!item) {
        item = {
          id: l.id_condominio,
          nome: l.condominioNome,
          count: 0,
          operators: new Set(),
        };
        map.set(l.id_condominio, item);
      }
      item.count += 1;
      item.operators.add(l.operatorKey);
    }
    const total = filteredLaunches.length;
    return Array.from(map.values())
      .map((c) => ({
        ...c,
        operatorsCount: c.operators.size,
        sharePct: total > 0 ? (c.count / total) * 100 : 0,
      }))
      .sort((a, b) => b.count - a.count);
  }, [filteredLaunches]);

  const origemRanking = useMemo(() => {
    const map = new Map<string, { key: string; label: string; count: number }>();
    for (const l of filteredLaunches) {
      const k = l.origem.toLowerCase();
      const existing = map.get(k);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(k, { key: k, label: l.origemLabel, count: 1 });
      }
    }
    const total = filteredLaunches.length;
    return Array.from(map.values())
      .map((o) => ({
        ...o,
        sharePct: total > 0 ? (o.count / total) * 100 : 0,
      }))
      .sort((a, b) => b.count - a.count);
  }, [filteredLaunches]);

  // KPIs principais
  const launchKpis = useMemo(() => {
    const total = filteredLaunches.length;
    const activeDays = new Set(filteredLaunches.map((l) => toLocalDateKey(l.createdDate))).size;
    const distinctCondos = new Set(filteredLaunches.map((l) => l.id_condominio)).size;
    const activeOps = new Set(filteredLaunches.map((l) => l.operatorKey)).size;
    const avgPerActiveDay = activeDays > 0 ? total / activeDays : 0;
    const delta = formatDeltaPercent(total, prevPeriodLaunchesCount);

    return {
      total,
      activeDays,
      distinctCondos,
      activeOps,
      avgPerActiveDay,
      delta,
      topOperator: operatorStats[0] || null,
    };
  }, [filteredLaunches, prevPeriodLaunchesCount, operatorStats]);

  // Lançamentos recentes filtrados pela busca
  const recentFiltered = useMemo(() => {
    const q = normalizeSearchText(recentSearch);
    if (!q) return filteredLaunches;
    return filteredLaunches.filter(
      (l) =>
        normalizeSearchText(l.operatorName).includes(q) ||
        normalizeSearchText(l.operatorEmail || '').includes(q) ||
        normalizeSearchText(l.condominioNome).includes(q) ||
        normalizeSearchText(l.id_despesa).includes(q) ||
        normalizeSearchText(l.origemLabel).includes(q)
    );
  }, [filteredLaunches, recentSearch]);

  // =========================================================================
  // ESTATÍSTICAS DOS DEMAIS MÓDULOS CAPTURADOS PELO SISTEMA
  // =========================================================================
  const notasStats = useMemo(() => {
    const notas = dataset?.notas || [];
    let ativas = 0;
    let canceladas = 0;
    let semVinculo = 0;
    let valorServicosAtivas = 0;
    let valorRetencoesAtivas = 0;
    let valorLiquidoAtivas = 0;
    let viaAdn = 0;
    let viaManual = 0;

    const byPadrao = new Map<string, number>();
    const byMonth = new Map<string, { ativas: number; canceladas: number }>();
    const manualByUser = new Map<string, number>();

    for (const n of notas) {
      const isCanc = n.status_nota === 'cancelada';
      if (isCanc) {
        canceladas += 1;
      } else {
        ativas += 1;
        valorServicosAtivas += n.valor_servicos;
        valorRetencoesAtivas += n.valor_retencoes;
        valorLiquidoAtivas += n.valor_liquido;
      }

      if (!n.id_condominio) semVinculo += 1;

      const email = String(n.criado_por_email || '').trim().toLowerCase();
      if (!email || email.includes('adn-sync') || email.includes('github-actions')) {
        viaAdn += 1;
      } else {
        viaManual += 1;
        const id = resolveOperatorIdentity({ email }, usersById, usersByEmail, dataset?.teamNamesById || {});
        manualByUser.set(id.name, (manualByUser.get(id.name) || 0) + 1);
      }

      const padraoLabel =
        n.tipo_padrao === 'nfse_nacional'
          ? 'NFS-e Nacional'
          : n.tipo_padrao === 'nfse_abrasf'
            ? 'NFS-e ABRASF'
            : n.tipo_padrao === 'nfe_servico'
              ? 'NF-e Serviço'
              : n.tipo_padrao || 'Outro';
      byPadrao.set(padraoLabel, (byPadrao.get(padraoLabel) || 0) + 1);

      if (n.mes_emissao) {
        const cur = byMonth.get(n.mes_emissao) || { ativas: 0, canceladas: 0 };
        if (isCanc) cur.canceladas += 1;
        else cur.ativas += 1;
        byMonth.set(n.mes_emissao, cur);
      }
    }

    const monthlyBuckets: TimelineBucket[] = Array.from(byMonth.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .slice(-12)
      .map(([mes, counts]) => ({
        key: mes,
        label: formatMonthKeyLabel(mes),
        fullLabel: `Competência ${mes}`,
        total: counts.ativas + counts.canceladas,
        segments: [
          { key: 'ativas', label: 'Ativas', color: '#2563EB', value: counts.ativas },
          ...(counts.canceladas > 0
            ? [{ key: 'canceladas', label: 'Canceladas', color: '#E11D48', value: counts.canceladas }]
            : []),
        ],
      }));

    return {
      total: notas.length,
      ativas,
      canceladas,
      semVinculo,
      valorServicosAtivas,
      valorRetencoesAtivas,
      valorLiquidoAtivas,
      viaAdn,
      viaManual,
      padroes: Array.from(byPadrao.entries())
        .map(([label, count]) => ({ label, count }))
        .sort((a, b) => b.count - a.count),
      manualTopUsers: Array.from(manualByUser.entries())
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count),
      monthlyBuckets,
    };
  }, [dataset, usersById, usersByEmail]);

  const lembretesStats = useMemo(() => {
    const list = dataset?.lembretes || [];
    const baixas = dataset?.lembreteBaixas || [];
    const ativos = list.filter((l) => l.ativo);
    const despesas = ativos.filter((l) => l.tipo === 'despesa').length;
    const anotacoes = ativos.filter((l) => l.tipo === 'anotacao').length;
    const prioAlta = ativos.filter((l) => l.prioridade === 'alta').length;
    const prioMedia = ativos.filter((l) => l.prioridade === 'media').length;
    const prioBaixa = ativos.filter((l) => l.prioridade === 'baixa').length;

    const autoConcluidas = baixas.filter((b) => b.auto_concluido).length;
    const manuais = baixas.filter((b) => b.baixado_manual && !b.auto_concluido).length;

    const byAuthor = new Map<string, { name: string; criados: number; baixados: number }>();
    for (const l of list) {
      if (!l.criado_por_email) continue;
      const id = resolveOperatorIdentity(
        { email: l.criado_por_email },
        usersById,
        usersByEmail,
        dataset?.teamNamesById || {}
      );
      const cur = byAuthor.get(id.key) || { name: id.name, criados: 0, baixados: 0 };
      cur.criados += 1;
      byAuthor.set(id.key, cur);
    }
    for (const b of baixas) {
      if (!b.baixado_por_email) continue;
      const id = resolveOperatorIdentity(
        { email: b.baixado_por_email },
        usersById,
        usersByEmail,
        dataset?.teamNamesById || {}
      );
      const cur = byAuthor.get(id.key) || { name: id.name, criados: 0, baixados: 0 };
      cur.baixados += 1;
      byAuthor.set(id.key, cur);
    }

    return {
      total: list.length,
      ativos: ativos.length,
      despesas,
      anotacoes,
      prioAlta,
      prioMedia,
      prioBaixa,
      totalBaixas: baixas.length,
      autoConcluidas,
      manuais,
      autores: Array.from(byAuthor.values()).sort(
        (a, b) => b.criados + b.baixados - (a.criados + a.baixados)
      ),
    };
  }, [dataset, usersById, usersByEmail]);

  const pdfIntelligenceStats = useMemo(() => {
    const rules = dataset?.pdfRules || [];
    const queue = dataset?.pdfQueue || [];
    const activeRules = rules.filter((r) => r.is_active);
    const totalUsages = rules.reduce((sum, r) => sum + (r.usage_count || 0), 0);
    const queueByStatus = {
      aprendido: queue.filter((q) => q.status === 'aprendido').length,
      pendente: queue.filter((q) => q.status === 'pendente' || q.status === 'processando').length,
      erro: queue.filter((q) => q.status === 'erro').length,
    };
    const topRules = activeRules
      .slice()
      .sort((a, b) => b.usage_count - a.usage_count)
      .slice(0, 6);

    return {
      totalRules: rules.length,
      activeRulesCount: activeRules.length,
      totalUsages,
      queueTotal: queue.length,
      queueByStatus,
      topRules,
    };
  }, [dataset]);

  const auxiliaryStats = useMemo(() => {
    const insc = (dataset?.inscricoes || []).filter((i) => i.ativo);
    const neoenergia = insc.filter((i) => i.concessionaria === 'neoenergia').length;
    const caesb = insc.filter((i) => i.concessionaria === 'caesb').length;
    const condosComInsc = new Set(insc.map((i) => i.id_condominio)).size;
    const enriquecidas = insc.filter((i) => i.origem === 'superlogica_enriquecida').length;

    const blacklist = dataset?.whatsappBlacklist || [];
    return {
      totalInscricoes: insc.length,
      neoenergia,
      caesb,
      condosComInsc,
      enriquecidas,
      manuais: insc.length - enriquecidas,
      blacklistTotal: blacklist.length,
    };
  }, [dataset]);

  // Tabela consolidada de Usuários & Acessos (cruzando Auth + todos os registros do sistema)
  const usersActivityRows = useMemo(() => {
    const users = dataset?.users || [];
    const nowMs = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;

    // Contadores por userKey
    const launchesTotalByKey = new Map<string, number>();
    const launchesPeriodByKey = new Map<string, number>();
    const lastLaunchByKey = new Map<string, string>();

    for (const l of enrichedLaunches) {
      launchesTotalByKey.set(l.operatorKey, (launchesTotalByKey.get(l.operatorKey) || 0) + 1);
      const prev = lastLaunchByKey.get(l.operatorKey);
      if (!prev || l.created_at > prev) lastLaunchByKey.set(l.operatorKey, l.created_at);
    }
    for (const l of periodLaunchesAll) {
      launchesPeriodByKey.set(l.operatorKey, (launchesPeriodByKey.get(l.operatorKey) || 0) + 1);
    }

    const notasByEmail = new Map<string, number>();
    for (const n of dataset?.notas || []) {
      const em = String(n.criado_por_email || '').trim().toLowerCase();
      if (em && !em.includes('adn-sync') && !em.includes('github-actions')) {
        notasByEmail.set(em, (notasByEmail.get(em) || 0) + 1);
      }
    }

    const lembretesByEmail = new Map<string, number>();
    for (const l of dataset?.lembretes || []) {
      const em = String(l.criado_por_email || '').trim().toLowerCase();
      if (em) lembretesByEmail.set(em, (lembretesByEmail.get(em) || 0) + 1);
    }
    for (const b of dataset?.lembreteBaixas || []) {
      const em = String(b.baixado_por_email || '').trim().toLowerCase();
      if (em) lembretesByEmail.set(em, (lembretesByEmail.get(em) || 0) + 1);
    }

    return users
      .map((u) => {
        const emailNorm = u.email.trim().toLowerCase();
        const signInMs = u.last_sign_in_at ? new Date(u.last_sign_in_at).getTime() : NaN;
        let recencyLabel = 'Nunca acessou';
        let recencyTone: 'green' | 'blue' | 'amber' | 'neutral' = 'neutral';
        if (!Number.isNaN(signInMs)) {
          const daysAgo = (nowMs - signInMs) / dayMs;
          if (daysAgo <= 1) {
            recencyLabel = 'Ativo nas últimas 24h';
            recencyTone = 'green';
          } else if (daysAgo <= 7) {
            recencyLabel = 'Ativo nos últimos 7 dias';
            recencyTone = 'blue';
          } else if (daysAgo <= 30) {
            recencyLabel = 'Ativo nos últimos 30 dias';
            recencyTone = 'amber';
          } else {
            recencyLabel = 'Sem acesso há mais de 30d';
            recencyTone = 'neutral';
          }
        }

        const totalL = launchesTotalByKey.get(u.user_id) || launchesTotalByKey.get(emailNorm) || 0;
        const periodL =
          launchesPeriodByKey.get(u.user_id) || launchesPeriodByKey.get(emailNorm) || 0;
        const lastL = lastLaunchByKey.get(u.user_id) || lastLaunchByKey.get(emailNorm) || null;

        return {
          ...u,
          displayName: u.nome || u.email,
          launchesPeriod: periodL,
          launchesTotal: totalL,
          lastLaunchAt: lastL,
          notasManuais: notasByEmail.get(emailNorm) || 0,
          interacoesLembretes: lembretesByEmail.get(emailNorm) || 0,
          recencyLabel,
          recencyTone,
          active7d: !Number.isNaN(signInMs) && nowMs - signInMs <= 7 * dayMs,
          active30d: !Number.isNaN(signInMs) && nowMs - signInMs <= 30 * dayMs,
        };
      })
      .sort((a, b) => b.launchesPeriod - a.launchesPeriod || b.launchesTotal - a.launchesTotal);
  }, [dataset, enrichedLaunches, periodLaunchesAll]);

  const handleExportCsv = () => {
    const rows = filteredLaunches.map((l) => ({
      dataHora: formatDateTimePtBr(l.created_at),
      operador: l.operatorName,
      email: l.operatorEmail || '',
      condominio: l.condominioNome,
      idDespesa: l.id_despesa,
      origem: l.origemLabel,
    }));
    exportLaunchesCsv(rows, `${period}_${toLocalDateKey(new Date())}`);
  };

  const selectedOperatorObj = selectedOperatorKey
    ? operatorStats.find((o) => o.key === selectedOperatorKey) || null
    : null;
  const selectedCondoName = selectedCondominioId
    ? condominioNameById.get(selectedCondominioId) || `Condomínio #${selectedCondominioId}`
    : null;

  return (
    <div className="space-y-5">
      {/* Cabeçalho principal + controles de período e exportação */}
      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="space-y-1.5 min-w-0">
            <nav
              aria-label="Navegação da área restrita"
              className="flex items-center gap-2 text-xs text-slate-500"
            >
              <button
                type="button"
                onClick={onBack}
                className="inline-flex items-center gap-1.5 font-medium text-slate-600 hover:text-slate-900 transition-colors cursor-pointer whitespace-nowrap"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Área Restrita</span>
              </button>
              <span aria-hidden="true">/</span>
              <span className="text-slate-900 font-medium truncate">Estatísticas do Sistema</span>
            </nav>

            <h1 className="text-lg font-bold text-slate-900 tracking-tight">
              Estatísticas e Produtividade
            </h1>
            <p className="text-xs text-slate-500 flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span>Dados reais capturados pelo sistema</span>
              {dataset && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">
                    {dataset.launches.length.toLocaleString('pt-BR')} lançamentos históricos
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">
                    Atualizado às{' '}
                    {dataset.fetchedAt.toLocaleTimeString('pt-BR', {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </>
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={loadStatistics}
              disabled={loading}
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Atualizar</span>
            </button>

            <button
              type="button"
              onClick={handleExportCsv}
              disabled={loading || filteredLaunches.length === 0}
              className="px-4 py-2 rounded-lg text-xs font-semibold border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-45 disabled:cursor-not-allowed text-slate-800 flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Exportar CSV</span>
            </button>
          </div>
        </div>

        {/* Barra de abas internas + filtro de período */}
        <div className="mt-4 pt-3.5 border-t border-slate-100 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div role="tablist" aria-label="Seções de estatísticas" className="flex items-center gap-5 overflow-x-auto">
            {(
              [
                { id: 'lancamentos', label: 'Lançamentos e Equipe' },
                { id: 'modulos', label: 'Módulos do Sistema' },
                { id: 'usuarios', label: 'Acessos e Usuários' },
              ] as Array<{ id: StatsTab; label: string }>
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`pb-2 text-xs font-medium border-b-2 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  activeTab === tab.id
                    ? 'border-blue-600 text-blue-600 font-semibold'
                    : 'border-transparent text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {activeTab !== 'modulos' && (
            <div
              className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start md:self-auto overflow-x-auto max-w-full"
              role="group"
              aria-label="Período de análise"
            >
              {PERIOD_OPTIONS.map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => handleSelectPeriod(opt.key)}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    period === opt.key
                      ? 'bg-white text-slate-900 shadow-2xs font-semibold'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Erro de carregamento */}
      {errorMsg && (
        <div className="bg-rose-50 border border-rose-200 rounded-xl px-4 py-3 text-xs text-rose-700 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Aviso quando tabela de auditoria de lançamentos ainda não existir */}
      {dataset && !dataset.moduleStatus.launches.available && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 text-xs text-amber-900 flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
          <span>
            A tabela <strong className="font-mono">public.despesas_criadores</strong> ainda não foi
            encontrada no Supabase. Execute a Seção 8 do arquivo{' '}
            <strong className="font-mono">docs/Supabase_Lembretes_e_Inscricoes.sql</strong> para
            começar a registrar os lançamentos por operador.
          </span>
        </div>
      )}

      {/* Skeleton de carregamento inicial */}
      {loading && !dataset ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {[0, 1, 2, 3].map((i) => (
              <div
                key={i}
                className="bg-white border border-slate-200 rounded-xl p-4 h-24 animate-pulse"
              >
                <div className="h-3 w-28 bg-slate-100 rounded" />
                <div className="h-7 w-20 bg-slate-200 rounded mt-3" />
                <div className="h-2.5 w-36 bg-slate-100 rounded mt-2" />
              </div>
            ))}
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-5 h-72 animate-pulse">
            <div className="h-4 w-44 bg-slate-200 rounded" />
            <div className="h-52 w-full bg-slate-100 rounded mt-4" />
          </div>
        </div>
      ) : dataset && activeTab === 'lancamentos' ? (
        /* =================================================================
           ABA 1: LANÇAMENTOS E EQUIPE
        ================================================================= */
        <div className="space-y-5">
          {/* Barra de filtro cruzado ativo */}
          {(selectedOperatorKey || selectedCondominioId) && (
            <div className="bg-blue-50/70 border border-blue-200 rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-blue-950">
              <div className="flex flex-wrap items-center gap-2">
                <Filter className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                <span className="font-medium">Filtro ativo:</span>
                {selectedOperatorObj && (
                  <span>
                    Operador <strong>{selectedOperatorObj.name}</strong>
                  </span>
                )}
                {selectedOperatorObj && selectedCondoName && <span aria-hidden="true">·</span>}
                {selectedCondoName && (
                  <span>
                    Condomínio <strong>{selectedCondoName}</strong>
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  setSelectedOperatorKey(null);
                  setSelectedCondominioId(null);
                }}
                className="inline-flex items-center gap-1 font-semibold text-blue-700 hover:text-blue-900 cursor-pointer whitespace-nowrap"
              >
                <X className="w-3.5 h-3.5" />
                <span>Limpar filtros</span>
              </button>
            </div>
          )}

          {/* Faixa de 4 KPIs principais */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {/* KPI 1 */}
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-xs font-medium text-slate-500">Lançamentos ({periodBounds.label})</div>
              <div className="mt-2 flex items-baseline justify-between gap-2">
                <span className="text-2xl font-bold text-slate-900 font-mono tabular-nums">
                  {launchKpis.total.toLocaleString('pt-BR')}
                </span>
                {launchKpis.delta.direction !== 'none' && (
                  <span
                    className={`inline-flex items-center gap-1 text-[11px] font-semibold tabular-nums ${
                      launchKpis.delta.direction === 'up'
                        ? 'text-emerald-700'
                        : launchKpis.delta.direction === 'down'
                          ? 'text-rose-700'
                          : 'text-slate-500'
                    }`}
                  >
                    {launchKpis.delta.direction === 'up' ? (
                      <TrendingUp className="w-3.5 h-3.5" />
                    ) : launchKpis.delta.direction === 'down' ? (
                      <TrendingDown className="w-3.5 h-3.5" />
                    ) : (
                      <Minus className="w-3.5 h-3.5" />
                    )}
                    <span>{launchKpis.delta.text}</span>
                  </span>
                )}
              </div>
              <div className="mt-1.5 text-[11px] text-slate-500 tabular-nums">
                Média de <strong className="text-slate-700">{launchKpis.avgPerActiveDay.toFixed(1)}</strong> por dia ativo ({launchKpis.activeDays}{' '}
                {launchKpis.activeDays === 1 ? 'dia' : 'dias'})
              </div>
            </div>

            {/* KPI 2 */}
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-xs font-medium text-slate-500">Operadores Lançando</div>
              <div className="mt-2 flex items-baseline gap-1.5">
                <span className="text-2xl font-bold text-slate-900 font-mono tabular-nums">
                  {launchKpis.activeOps}
                </span>
                {dataset.users.length > 0 && (
                  <span className="text-xs text-slate-400 font-mono tabular-nums">
                    / {dataset.users.length} cadastrados
                  </span>
                )}
              </div>
              <div className="mt-1.5 text-[11px] text-slate-500 truncate">
                {launchKpis.topOperator ? (
                  <>
                    Maior volume:{' '}
                    <strong className="text-slate-700">{launchKpis.topOperator.name}</strong> (
                    <span className="font-mono tabular-nums">
                      {launchKpis.topOperator.sharePct.toFixed(0)}%
                    </span>
                    )
                  </>
                ) : (
                  'Sem lançamentos no período'
                )}
              </div>
            </div>

            {/* KPI 3 */}
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-xs font-medium text-slate-500">Condomínios Atendidos</div>
              <div className="mt-2 flex items-baseline gap-1.5">
                <span className="text-2xl font-bold text-slate-900 font-mono tabular-nums">
                  {launchKpis.distinctCondos}
                </span>
                {officialCondosCount > 0 && (
                  <span className="text-xs text-slate-400 font-mono tabular-nums">
                    / {officialCondosCount} na carteira
                  </span>
                )}
              </div>
              <div className="mt-1.5 text-[11px] text-slate-500 tabular-nums">
                {launchKpis.distinctCondos > 0 ? (
                  <>
                    Média de{' '}
                    <strong className="text-slate-700">
                      {(launchKpis.total / launchKpis.distinctCondos).toFixed(1)}
                    </strong>{' '}
                    lançamentos por condomínio
                  </>
                ) : (
                  'Nenhum condomínio movimentado'
                )}
              </div>
            </div>

            {/* KPI 4 */}
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-xs font-medium text-slate-500">Pico de Operação</div>
              <div className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
                {rhythmStats.peakHour >= 0
                  ? `${String(rhythmStats.peakHour).padStart(2, '0')}h–${String(
                      (rhythmStats.peakHour + 1) % 24
                    ).padStart(2, '0')}h`
                  : '—'}
              </div>
              <div className="mt-1.5 text-[11px] text-slate-500 truncate">
                {rhythmStats.peakWeekday >= 0 ? (
                  <>
                    Dia mais intenso:{' '}
                    <strong className="text-slate-700">
                      {WEEKDAY_FULL[rhythmStats.peakWeekday]}
                    </strong>{' '}
                    · <span className="tabular-nums">{rhythmStats.businessHoursPct.toFixed(0)}% horário comercial</span>
                  </>
                ) : (
                  'Aguardando volume no período'
                )}
              </div>
            </div>
          </div>

          {/* Gráfico Principal: Evolução Temporal dos Lançamentos */}
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-4">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Evolução de Lançamentos no Tempo
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Volume de despesas registradas pelo aplicativo{' '}
                  {stackedTimeline ? 'empilhado por operador' : 'em total consolidado'}.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {/* Modo Total vs Empilhado */}
                <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                  <button
                    type="button"
                    onClick={() => setStackedTimeline(true)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                      stackedTimeline
                        ? 'bg-white text-slate-900 shadow-2xs font-semibold'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Por Operador
                  </button>
                  <button
                    type="button"
                    onClick={() => setStackedTimeline(false)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                      !stackedTimeline
                        ? 'bg-white text-slate-900 shadow-2xs font-semibold'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Total
                  </button>
                </div>

                {/* Granularidade Dia / Semana / Mês */}
                <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                  {(
                    [
                      { k: 'day', l: 'Dia' },
                      { k: 'week', l: 'Semana' },
                      { k: 'month', l: 'Mês' },
                    ] as Array<{ k: Granularity; l: string }>
                  ).map((g) => (
                    <button
                      key={g.k}
                      type="button"
                      onClick={() => setGranularity(g.k)}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                        granularity === g.k
                          ? 'bg-white text-slate-900 shadow-2xs font-semibold'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {g.l}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <TimelineBarChart buckets={timelineBuckets} stacked={stackedTimeline} />

            {/* Legenda horizontal compacta quando empilhado */}
            {stackedTimeline && operatorStats.length > 0 && (
              <div className="mt-4 pt-3 border-t border-slate-100 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-slate-600">
                {operatorStats.slice(0, 8).map((op) => (
                  <button
                    key={op.key}
                    type="button"
                    onClick={() =>
                      setSelectedOperatorKey((curr) => (curr === op.key ? null : op.key))
                    }
                    className={`inline-flex items-center gap-1.5 cursor-pointer hover:text-slate-900 transition-opacity ${
                      selectedOperatorKey && selectedOperatorKey !== op.key ? 'opacity-40' : ''
                    }`}
                  >
                    <span
                      className="w-2.5 h-2.5 rounded-xs shrink-0"
                      style={{ backgroundColor: op.color }}
                    />
                    <span>{op.name}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Divisão 2 colunas: Participação (Donut) + Ranking de Quem Tem Lançado */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* Participação Percentual */}
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="mb-4">
                <h2 className="text-sm font-semibold text-slate-900">
                  Participação por Operador
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Clique em um operador para filtrar todos os gráficos e tabelas.
                </p>
              </div>
              <OperatorDonutChart
                slices={donutSlices}
                selectedKey={selectedOperatorKey}
                onSelectSlice={(key) =>
                  setSelectedOperatorKey((curr) => (curr === key ? null : key))
                }
                centerLabel="lançamentos"
              />
            </div>

            {/* Ranking Comparativo */}
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="mb-4 flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">Quem Mais Tem Lançado</h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Comparativo direto de volume e alcance de condomínios no período.
                  </p>
                </div>
                <span className="text-[11px] text-slate-400 tabular-nums shrink-0">
                  {operatorStats.length} {operatorStats.length === 1 ? 'operador' : 'operadores'}
                </span>
              </div>

              {operatorStats.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-400">
                  Nenhum lançamento registrado neste período.
                </div>
              ) : (
                <div className="space-y-3">
                  {operatorStats.slice(0, 8).map((op, idx) => {
                    const maxOpCount = operatorStats[0]?.count || 1;
                    const barPct = (op.count / maxOpCount) * 100;
                    const isSelected = selectedOperatorKey === op.key;
                    return (
                      <button
                        key={op.key}
                        type="button"
                        onClick={() =>
                          setSelectedOperatorKey((curr) => (curr === op.key ? null : op.key))
                        }
                        className={`w-full text-left rounded-lg p-2 -mx-2 transition-colors cursor-pointer ${
                          isSelected ? 'bg-blue-50/80' : 'hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-medium text-slate-900 truncate">
                            <span className="font-mono text-slate-400 mr-1.5 tabular-nums">
                              {String(idx + 1).padStart(2, '0')}.
                            </span>
                            {op.name}
                          </span>
                          <span className="font-mono tabular-nums text-slate-700 shrink-0">
                            <strong className="text-slate-900">{op.count}</strong>{' '}
                            <span className="text-slate-400">({op.sharePct.toFixed(1)}%)</span>
                          </span>
                        </div>
                        <div className="mt-1.5 h-2 w-full bg-slate-100 rounded-full overflow-hidden">
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${Math.max(2, barPct)}%`,
                              backgroundColor: op.color,
                            }}
                          />
                        </div>
                        <div className="mt-1 flex items-center justify-between text-[11px] text-slate-400 tabular-nums">
                          <span>
                            {op.condosCount} {op.condosCount === 1 ? 'condomínio' : 'condomínios'} ·{' '}
                            {op.avgPerActiveDay.toFixed(1)}/dia ativo
                          </span>
                          <span>Último: {formatRelativeTimePtBr(op.lastLaunchAt)}</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Tabela de Detalhamento por Operador */}
          {operatorStats.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">
                    Desempenho Detalhado por Operador
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Produção, cobertura de condomínios e recência de atividade em {periodBounds.label.toLowerCase()}.
                  </p>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                      <th className="py-2.5 px-4">Operador</th>
                      <th className="py-2.5 px-4 text-right">Lançamentos</th>
                      <th className="py-2.5 px-4 text-right">Participação</th>
                      <th className="py-2.5 px-4 text-right">Condomínios</th>
                      <th className="py-2.5 px-4 text-right">Dias Ativos</th>
                      <th className="py-2.5 px-4 text-right">Média / Dia</th>
                      <th className="py-2.5 px-4">Principal Canal</th>
                      <th className="py-2.5 px-4 text-right">Último Lançamento</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-xs">
                    {operatorStats.map((op) => {
                      const isSelected = selectedOperatorKey === op.key;
                      return (
                        <tr
                          key={op.key}
                          onClick={() =>
                            setSelectedOperatorKey((curr) => (curr === op.key ? null : op.key))
                          }
                          className={`cursor-pointer transition-colors ${
                            isSelected ? 'bg-blue-50/60' : 'hover:bg-slate-50/70'
                          }`}
                        >
                          <td className="py-2.5 px-4">
                            <div className="flex items-center gap-2">
                              <span
                                className="w-2.5 h-2.5 rounded-xs shrink-0"
                                style={{ backgroundColor: op.color }}
                              />
                              <div className="min-w-0">
                                <div className="font-semibold text-slate-900 truncate">{op.name}</div>
                                {op.email && op.email !== op.name.toLowerCase() && (
                                  <div className="text-[11px] text-slate-400 truncate">{op.email}</div>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono font-semibold text-slate-900 tabular-nums">
                            {op.count.toLocaleString('pt-BR')}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono text-slate-600 tabular-nums">
                            {op.sharePct.toFixed(1)}%
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono text-slate-700 tabular-nums">
                            {op.condosCount}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono text-slate-700 tabular-nums">
                            {op.activeDaysCount}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono text-slate-700 tabular-nums">
                            {op.avgPerActiveDay.toFixed(1)}
                          </td>
                          <td className="py-2.5 px-4 text-slate-600">{op.topOrigem}</td>
                          <td className="py-2.5 px-4 text-right text-slate-600 font-mono tabular-nums whitespace-nowrap">
                            {formatDateTimePtBr(op.lastLaunchAt)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Divisão 2 colunas: Ritmo Operacional + Top Condomínios / Canais */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* Ritmo Operacional (Por Hora / Dia da Semana) */}
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="flex items-center justify-between gap-2 mb-4">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">Ritmo Operacional</h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Distribuição dos lançamentos ao longo do dia e da semana.
                  </p>
                </div>
                <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg shrink-0">
                  <button
                    type="button"
                    onClick={() => setRhythmMode('hour')}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer whitespace-nowrap ${
                      rhythmMode === 'hour'
                        ? 'bg-white text-slate-900 shadow-2xs font-semibold'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Por Hora
                  </button>
                  <button
                    type="button"
                    onClick={() => setRhythmMode('weekday')}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer whitespace-nowrap ${
                      rhythmMode === 'weekday'
                        ? 'bg-white text-slate-900 shadow-2xs font-semibold'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Dia da Semana
                  </button>
                </div>
              </div>

              {rhythmMode === 'hour' ? (
                <HourlyActivityChart countsByHour={rhythmStats.hours} />
              ) : (
                <WeekdayDistributionChart countsByWeekday={rhythmStats.weekdays} />
              )}
            </div>

            {/* Top Condomínios & Canais de Origem */}
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="flex items-center justify-between gap-2 mb-4">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">
                    {breakdownMode === 'condos'
                      ? 'Condomínios com Mais Lançamentos'
                      : 'Origem / Módulo dos Lançamentos'}
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {breakdownMode === 'condos'
                      ? 'Clique em um condomínio para filtrar os gráficos.'
                      : 'Distribuição por funcionalidade usada para cadastrar despesas.'}
                  </p>
                </div>
                <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg shrink-0">
                  <button
                    type="button"
                    onClick={() => setBreakdownMode('condos')}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer whitespace-nowrap ${
                      breakdownMode === 'condos'
                        ? 'bg-white text-slate-900 shadow-2xs font-semibold'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Condomínios
                  </button>
                  <button
                    type="button"
                    onClick={() => setBreakdownMode('origens')}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer whitespace-nowrap ${
                      breakdownMode === 'origens'
                        ? 'bg-white text-slate-900 shadow-2xs font-semibold'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Canais
                  </button>
                </div>
              </div>

              {breakdownMode === 'condos' ? (
                condoRanking.length === 0 ? (
                  <div className="py-10 text-center text-xs text-slate-400">
                    Nenhum condomínio com lançamentos no período.
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {condoRanking.slice(0, 8).map((c) => {
                      const maxC = condoRanking[0]?.count || 1;
                      const isSel = selectedCondominioId === c.id;
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() =>
                            setSelectedCondominioId((curr) => (curr === c.id ? null : c.id))
                          }
                          className={`w-full text-left rounded-lg px-2 py-1.5 -mx-2 transition-colors cursor-pointer ${
                            isSel ? 'bg-blue-50/80' : 'hover:bg-slate-50'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-medium text-slate-800 truncate">{c.nome}</span>
                            <span className="font-mono tabular-nums text-[11px] text-slate-600 shrink-0">
                              <strong className="text-slate-900">{c.count}</strong> (
                              {c.sharePct.toFixed(1)}%)
                            </span>
                          </div>
                          <div className="mt-1 h-1.5 w-full bg-slate-100 rounded-full overflow-hidden">
                            <div
                              className="h-full bg-slate-800 rounded-full"
                              style={{ width: `${Math.max(2, (c.count / maxC) * 100)}%` }}
                            />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )
              ) : origemRanking.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-400">
                  Nenhum registro no período.
                </div>
              ) : (
                <div className="space-y-3">
                  {origemRanking.map((o, idx) => {
                    const maxO = origemRanking[0]?.count || 1;
                    return (
                      <div key={o.key}>
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-medium text-slate-800">{o.label}</span>
                          <span className="font-mono tabular-nums text-[11px] text-slate-600">
                            <strong className="text-slate-900">{o.count}</strong> (
                            {o.sharePct.toFixed(1)}%)
                          </span>
                        </div>
                        <div className="mt-1 h-2 w-full bg-slate-100 rounded-full overflow-hidden">
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${Math.max(2, (o.count / maxO) * 100)}%`,
                              backgroundColor:
                                OPERATOR_CHART_PALETTE[idx % OPERATOR_CHART_PALETTE.length],
                            }}
                          />
                        </div>
                      </div>
                    );
                  })}
                  <p className="text-[11px] text-slate-400 pt-2 border-t border-slate-100">
                    Lançamentos anteriores a esta atualização aparecem como &ldquo;Aplicativo (Geral)&rdquo;;
                    os novos passam a registrar automaticamente o módulo exato (Manual, PDF, Lote, Folha, DARF, FGTS ou Recorrentes).
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Registro Recente de Lançamentos */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Últimos Lançamentos Registrados
                </h2>
                <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                  {recentFiltered.length.toLocaleString('pt-BR')} registros encontrados no filtro atual
                </p>
              </div>
              <div className="relative w-full sm:w-72">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={recentSearch}
                  onChange={(e) => {
                    setRecentSearch(e.target.value);
                    setRecentVisibleCount(25);
                  }}
                  placeholder="Filtrar por operador, condomínio ou ID..."
                  className="w-full pl-9 pr-8 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 text-slate-800 placeholder:text-slate-400"
                />
                {recentSearch && (
                  <button
                    type="button"
                    onClick={() => setRecentSearch('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                    aria-label="Limpar busca"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            {recentFiltered.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-400">
                Nenhum lançamento corresponde aos filtros aplicados.
              </div>
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                        <th className="py-2.5 px-4">Data / Hora</th>
                        <th className="py-2.5 px-4">Operador</th>
                        <th className="py-2.5 px-4">Condomínio</th>
                        <th className="py-2.5 px-4">Canal</th>
                        <th className="py-2.5 px-4 text-right">ID Despesa</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 text-xs">
                      {recentFiltered.slice(0, recentVisibleCount).map((row) => (
                        <tr key={row.id} className="hover:bg-slate-50/70">
                          <td className="py-2.5 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                            {formatDateTimePtBr(row.created_at)}
                          </td>
                          <td className="py-2.5 px-4 font-medium text-slate-900">
                            {row.operatorName}
                          </td>
                          <td className="py-2.5 px-4 text-slate-700">{row.condominioNome}</td>
                          <td className="py-2.5 px-4 text-slate-600 whitespace-nowrap">
                            {row.origemLabel}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-500">
                            #{row.id_despesa}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {recentFiltered.length > recentVisibleCount && (
                  <div className="px-5 py-3 border-t border-slate-100 bg-slate-50/50 flex justify-center">
                    <button
                      type="button"
                      onClick={() => setRecentVisibleCount((c) => c + 50)}
                      className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 hover:text-slate-900 cursor-pointer"
                    >
                      <ChevronDown className="w-4 h-4" />
                      <span>
                        Carregar mais ({recentFiltered.length - recentVisibleCount} restantes)
                      </span>
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      ) : dataset && activeTab === 'modulos' ? (
        /* =================================================================
           ABA 2: MÓDULOS DO SISTEMA (DEMAIS DADOS CAPTURADOS NO SUPABASE)
        ================================================================= */
        <div className="space-y-5">
          {/* Bloco 1: Repositório de Notas Fiscais */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 pb-3 border-b border-slate-100">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Repositório de Notas Fiscais (XML)
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Notas capturadas automaticamente pela integração ADN e enviadas manualmente pela equipe.
                </p>
              </div>
              <div className="text-xs text-slate-500 tabular-nums">
                {dataset.moduleStatus.notas.available ? (
                  <>
                    <strong className="text-slate-900">
                      {notasStats.total.toLocaleString('pt-BR')}
                    </strong>{' '}
                    notas armazenadas ·{' '}
                    <strong className="text-slate-900">{notasStats.ativas.toLocaleString('pt-BR')}</strong>{' '}
                    ativas ·{' '}
                    <strong className="text-rose-700">{notasStats.canceladas.toLocaleString('pt-BR')}</strong>{' '}
                    canceladas
                  </>
                ) : (
                  <span className="text-amber-700">Módulo ainda não inicializado no banco</span>
                )}
              </div>
            </div>

            {dataset.moduleStatus.notas.available && (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  <div className="border border-slate-200/80 rounded-lg p-3.5">
                    <div className="text-[11px] text-slate-500">Valor Bruto (Notas Ativas)</div>
                    <div className="mt-1.5 text-lg font-bold text-slate-900 font-mono tabular-nums">
                      {formatCurrencyBrl(notasStats.valorServicosAtivas)}
                    </div>
                    <div className="mt-1 text-[11px] text-slate-400 tabular-nums">
                      Líquido: {formatCurrencyBrl(notasStats.valorLiquidoAtivas)}
                    </div>
                  </div>
                  <div className="border border-slate-200/80 rounded-lg p-3.5">
                    <div className="text-[11px] text-slate-500">Retenções Identificadas</div>
                    <div className="mt-1.5 text-lg font-bold text-slate-900 font-mono tabular-nums">
                      {formatCurrencyBrl(notasStats.valorRetencoesAtivas)}
                    </div>
                    <div className="mt-1 text-[11px] text-slate-400 tabular-nums">
                      {notasStats.valorServicosAtivas > 0
                        ? `${((notasStats.valorRetencoesAtivas / notasStats.valorServicosAtivas) * 100).toFixed(1)}% do valor bruto`
                        : '0% do valor bruto'}
                    </div>
                  </div>
                  <div className="border border-slate-200/80 rounded-lg p-3.5">
                    <div className="text-[11px] text-slate-500">Origem da Ingestão</div>
                    <div className="mt-1.5 text-lg font-bold text-slate-900 font-mono tabular-nums">
                      {notasStats.total > 0
                        ? `${Math.round((notasStats.viaAdn / notasStats.total) * 100)}% ADN`
                        : '—'}
                    </div>
                    <div className="mt-1 text-[11px] text-slate-400 tabular-nums">
                      {notasStats.viaAdn} automáticas · {notasStats.viaManual} manuais
                    </div>
                  </div>
                  <div className="border border-slate-200/80 rounded-lg p-3.5">
                    <div className="text-[11px] text-slate-500">Notas Sem Condomínio Vinculado</div>
                    <div
                      className={`mt-1.5 text-lg font-bold font-mono tabular-nums ${
                        notasStats.semVinculo > 0 ? 'text-amber-700' : 'text-emerald-700'
                      }`}
                    >
                      {notasStats.semVinculo.toLocaleString('pt-BR')}
                    </div>
                    <div className="mt-1 text-[11px] text-slate-400">
                      {notasStats.semVinculo > 0
                        ? 'Aguardando associação de CNPJ'
                        : '100% vinculadas à carteira'}
                    </div>
                  </div>
                </div>

                {/* Gráfico mensal de notas */}
                <div className="pt-2">
                  <div className="text-xs font-semibold text-slate-800 mb-2">
                    Notas Capturadas por Mês de Emissão (últimos 12 meses com movimento)
                  </div>
                  <TimelineBarChart
                    buckets={notasStats.monthlyBuckets}
                    stacked={true}
                    height={210}
                    emptyMessage="Nenhuma nota fiscal armazenada ainda."
                    unitLabel="notas"
                  />
                </div>

                {/* Padrões fiscais + Uploads manuais por usuário */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-3 border-t border-slate-100">
                  <div>
                    <div className="text-xs font-semibold text-slate-800 mb-2.5">
                      Distribuição por Padrão Fiscal
                    </div>
                    {notasStats.padroes.length === 0 ? (
                      <div className="text-xs text-slate-400">Sem registros.</div>
                    ) : (
                      <div className="space-y-2">
                        {notasStats.padroes.map((p) => (
                          <div key={p.label} className="flex items-center justify-between text-xs">
                            <span className="text-slate-700">{p.label}</span>
                            <span className="font-mono tabular-nums text-slate-900 font-semibold">
                              {p.count.toLocaleString('pt-BR')}{' '}
                              <span className="text-slate-400 font-normal">
                                ({((p.count / Math.max(1, notasStats.total)) * 100).toFixed(1)}%)
                              </span>
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div>
                    <div className="text-xs font-semibold text-slate-800 mb-2.5">
                      Uploads Manuais por Operador
                    </div>
                    {notasStats.manualTopUsers.length === 0 ? (
                      <div className="text-xs text-slate-400">
                        Todas as notas foram capturadas automaticamente via ADN.
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {notasStats.manualTopUsers.slice(0, 6).map((u) => (
                          <div key={u.name} className="flex items-center justify-between text-xs">
                            <span className="text-slate-700 truncate">{u.name}</span>
                            <span className="font-mono tabular-nums text-slate-900 font-semibold shrink-0 ml-2">
                              {u.count} {u.count === 1 ? 'nota' : 'notas'}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>

          {/* Bloco 2: Lembretes & Baixas + Inteligência de PDF */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* Lembretes e Baixas */}
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="pb-3 border-b border-slate-100">
                <h2 className="text-sm font-semibold text-slate-900">Lembretes e Baixas</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Controle compartilhado de despesas recorrentes, anotações e baixas mensais.
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="border border-slate-200/80 rounded-lg p-3">
                  <div className="text-[11px] text-slate-500">Lembretes Ativos</div>
                  <div className="mt-1 text-xl font-bold text-slate-900 font-mono tabular-nums">
                    {lembretesStats.ativos}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-400 tabular-nums">
                    {lembretesStats.despesas} despesas · {lembretesStats.anotacoes} anotações
                  </div>
                </div>
                <div className="border border-slate-200/80 rounded-lg p-3">
                  <div className="text-[11px] text-slate-500">Baixas Registradas</div>
                  <div className="mt-1 text-xl font-bold text-slate-900 font-mono tabular-nums">
                    {lembretesStats.totalBaixas}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-400 tabular-nums">
                    {lembretesStats.autoConcluidas} automáticas · {lembretesStats.manuais} manuais
                  </div>
                </div>
              </div>

              <div className="text-xs text-slate-600 flex flex-wrap items-center gap-x-2 gap-y-1 tabular-nums">
                <span className="font-medium text-slate-700">Prioridades ativas:</span>
                <span className="text-rose-700 font-medium">{lembretesStats.prioAlta} alta</span>
                <span aria-hidden="true">·</span>
                <span className="text-amber-700 font-medium">{lembretesStats.prioMedia} média</span>
                <span aria-hidden="true">·</span>
                <span>{lembretesStats.prioBaixa} baixa</span>
              </div>

              {lembretesStats.autores.length > 0 && (
                <div className="pt-3 border-t border-slate-100">
                  <div className="text-xs font-semibold text-slate-800 mb-2">
                    Atividade da Equipe em Lembretes
                  </div>
                  <div className="space-y-1.5">
                    {lembretesStats.autores.slice(0, 5).map((a) => (
                      <div key={a.name} className="flex items-center justify-between text-xs">
                        <span className="text-slate-700 truncate">{a.name}</span>
                        <span className="font-mono tabular-nums text-[11px] text-slate-500 shrink-0 ml-2">
                          <strong className="text-slate-900">{a.criados}</strong> criados ·{' '}
                          <strong className="text-slate-900">{a.baixados}</strong> baixas
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Inteligência de Leitura de PDF */}
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="pb-3 border-b border-slate-100">
                <h2 className="text-sm font-semibold text-slate-900">
                  Inteligência de Leitura de PDF
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Regras determinísticas aprendidas para extrair notas e boletos sem custo extra de IA.
                </p>
              </div>

              {!dataset.moduleStatus.pdfRules.available ? (
                <div className="py-6 text-xs text-slate-400">
                  Tabelas de memória de layout PDF ainda não inicializadas no Supabase.
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div className="border border-slate-200/80 rounded-lg p-3">
                      <div className="text-[11px] text-slate-500">Layouts Aprendidos</div>
                      <div className="mt-1 text-xl font-bold text-slate-900 font-mono tabular-nums">
                        {pdfIntelligenceStats.activeRulesCount}
                      </div>
                      <div className="mt-1 text-[11px] text-slate-400 tabular-nums">
                        {pdfIntelligenceStats.totalRules} regras totais cadastradas
                      </div>
                    </div>
                    <div className="border border-slate-200/80 rounded-lg p-3">
                      <div className="text-[11px] text-slate-500">Leituras Reaproveitadas</div>
                      <div className="mt-1 text-xl font-bold text-slate-900 font-mono tabular-nums">
                        {pdfIntelligenceStats.totalUsages.toLocaleString('pt-BR')}
                      </div>
                      <div className="mt-1 text-[11px] text-slate-400 tabular-nums">
                        Fila: {pdfIntelligenceStats.queueByStatus.aprendido} aprendidos ·{' '}
                        {pdfIntelligenceStats.queueByStatus.pendente} pendentes ·{' '}
                        {pdfIntelligenceStats.queueByStatus.erro} erros
                      </div>
                    </div>
                  </div>

                  {pdfIntelligenceStats.topRules.length > 0 && (
                    <div className="pt-3 border-t border-slate-100">
                      <div className="text-xs font-semibold text-slate-800 mb-2">
                        Layouts Mais Reutilizados
                      </div>
                      <div className="space-y-1.5">
                        {pdfIntelligenceStats.topRules.map((rule) => (
                          <div key={rule.id} className="flex items-center justify-between text-xs gap-2">
                            <span className="text-slate-700 truncate">{rule.layout_name}</span>
                            <span className="font-mono tabular-nums text-[11px] text-slate-600 shrink-0">
                              <strong className="text-slate-900">{rule.usage_count}x</strong>
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>

          {/* Bloco 3: Cadastros Auxiliares (Inscrições de Consumo & Lista Negra WhatsApp) */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <h2 className="text-sm font-semibold text-slate-900">
                Inscrições de Consumo (Neoenergia / CAESB)
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Cobertura de matrículas de energia e água mapeadas por condomínio.
              </p>
              <div className="mt-4 grid grid-cols-3 gap-3 text-xs">
                <div>
                  <div className="text-[11px] text-slate-500">Total Ativas</div>
                  <div className="mt-0.5 text-lg font-bold text-slate-900 font-mono tabular-nums">
                    {auxiliaryStats.totalInscricoes}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Neoenergia</div>
                  <div className="mt-0.5 text-lg font-bold text-slate-900 font-mono tabular-nums">
                    {auxiliaryStats.neoenergia}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">CAESB</div>
                  <div className="mt-0.5 text-lg font-bold text-slate-900 font-mono tabular-nums">
                    {auxiliaryStats.caesb}
                  </div>
                </div>
              </div>
              <div className="mt-3 pt-3 border-t border-slate-100 text-[11px] text-slate-500 tabular-nums">
                {auxiliaryStats.condosComInsc} condomínios mapeados · {auxiliaryStats.enriquecidas}{' '}
                enriquecidas pela Superlógica · {auxiliaryStats.manuais} manuais
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <h2 className="text-sm font-semibold text-slate-900">
                Lista Negra de Lembretes WhatsApp
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Fornecedores suprimidos globalmente dos alertas de cobrança via WhatsApp.
              </p>
              <div className="mt-4 flex items-baseline gap-2">
                <span className="text-2xl font-bold text-slate-900 font-mono tabular-nums">
                  {auxiliaryStats.blacklistTotal}
                </span>
                <span className="text-xs text-slate-500">
                  {auxiliaryStats.blacklistTotal === 1
                    ? 'fornecedor bloqueado'
                    : 'fornecedores bloqueados'}
                </span>
              </div>
              <div className="mt-3 pt-3 border-t border-slate-100 text-[11px] text-slate-500">
                {dataset.whatsappBlacklist.length > 0
                  ? `Último bloqueio: ${dataset.whatsappBlacklist[0].fornecedor_nome} (${formatRelativeTimePtBr(
                      dataset.whatsappBlacklist[0].created_at
                    )})`
                  : 'Nenhum fornecedor na lista negra no momento.'}
              </div>
            </div>
          </div>
        </div>
      ) : dataset && activeTab === 'usuarios' ? (
        /* =================================================================
           ABA 3: ACESSOS E USUÁRIOS
        ================================================================= */
        <div className="space-y-5">
          {!dataset.moduleStatus.users.available && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 text-xs text-amber-900 flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
              <span>{dataset.moduleStatus.users.error}</span>
            </div>
          )}

          {/* KPIs de Usuários */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-xs font-medium text-slate-500">Contas Cadastradas</div>
              <div className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
                {usersActivityRows.length}
              </div>
              <div className="mt-1.5 text-[11px] text-slate-500 tabular-nums">
                {usersActivityRows.filter((u) => u.role === 'admin').length} administradores ·{' '}
                {usersActivityRows.filter((u) => u.role !== 'admin').length} operadores
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-xs font-medium text-slate-500">Ativos nos Últimos 7 Dias</div>
              <div className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
                {usersActivityRows.filter((u) => u.active7d).length}
              </div>
              <div className="mt-1.5 text-[11px] text-slate-500 tabular-nums">
                {usersActivityRows.length > 0
                  ? `${Math.round(
                      (usersActivityRows.filter((u) => u.active7d).length /
                        usersActivityRows.length) *
                        100
                    )}% da equipe conectada recentemente`
                  : '—'}
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-xs font-medium text-slate-500">Ativos nos Últimos 30 Dias</div>
              <div className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
                {usersActivityRows.filter((u) => u.active30d).length}
              </div>
              <div className="mt-1.5 text-[11px] text-slate-500 tabular-nums">
                {usersActivityRows.filter((u) => !u.last_sign_in_at).length} nunca acessaram o
                sistema
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-xs font-medium text-slate-500">Perfis Sem Nome Definido</div>
              <div className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
                {usersActivityRows.filter((u) => !u.nome).length}
              </div>
              <div className="mt-1.5 text-[11px] text-slate-500">
                Configurável em Manutenção de Usuários
              </div>
            </div>
          </div>

          {/* Tabela consolidada de atividade por usuário */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-100">
              <h2 className="text-sm font-semibold text-slate-900">
                Mapa de Atividade e Acessos da Equipe
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Cruzamento entre login no Supabase Auth, lançamentos ({periodBounds.label.toLowerCase()} e histórico) e ações nos módulos internos.
              </p>
            </div>

            {usersActivityRows.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-400">
                Nenhum usuário retornado.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                      <th className="py-2.5 px-4">Usuário</th>
                      <th className="py-2.5 px-4">Perfil</th>
                      <th className="py-2.5 px-4">Situação de Acesso</th>
                      <th className="py-2.5 px-4 text-right">Lanç. ({periodBounds.label})</th>
                      <th className="py-2.5 px-4 text-right">Lanç. Histórico</th>
                      <th className="py-2.5 px-4 text-right">Notas Manuais</th>
                      <th className="py-2.5 px-4 text-right">Lembretes / Baixas</th>
                      <th className="py-2.5 px-4 text-right">Último Login</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-xs">
                    {usersActivityRows.map((u) => (
                      <tr key={u.user_id} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-4">
                          <div className="font-semibold text-slate-900">{u.displayName}</div>
                          {u.nome && (
                            <div className="text-[11px] text-slate-400">{u.email}</div>
                          )}
                        </td>
                        <td className="py-2.5 px-4 text-slate-600">
                          {u.role === 'admin' ? 'Administrador' : 'Operador'}
                        </td>
                        <td className="py-2.5 px-4">
                          <span
                            className={`font-medium ${
                              u.recencyTone === 'green'
                                ? 'text-emerald-700'
                                : u.recencyTone === 'blue'
                                  ? 'text-blue-700'
                                  : u.recencyTone === 'amber'
                                    ? 'text-amber-700'
                                    : 'text-slate-400'
                            }`}
                          >
                            {u.recencyLabel}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono font-semibold text-slate-900 tabular-nums">
                          {u.launchesPeriod.toLocaleString('pt-BR')}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono text-slate-600 tabular-nums">
                          {u.launchesTotal.toLocaleString('pt-BR')}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono text-slate-600 tabular-nums">
                          {u.notasManuais.toLocaleString('pt-BR')}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono text-slate-600 tabular-nums">
                          {u.interacoesLembretes.toLocaleString('pt-BR')}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-500 whitespace-nowrap">
                          {formatDateTimePtBr(u.last_sign_in_at)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl py-14 px-6 text-center">
          <div className="w-11 h-11 rounded-xl bg-slate-100 text-slate-500 flex items-center justify-center mx-auto mb-3">
            <BarChart3 className="w-5 h-5" />
          </div>
          <h2 className="text-sm font-semibold text-slate-900">
            Nenhum dado carregado ainda
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            Clique em <strong>Atualizar</strong> para consultar as estatísticas no Supabase.
          </p>
        </div>
      )}
    </div>
  );
};
