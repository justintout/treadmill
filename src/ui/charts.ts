// Leak-free Apache ECharts helpers using ResizeObserver and tree-shaken core imports.

import * as echarts from "echarts/core";
import { BarChart, LineChart } from "echarts/charts";
import { GridComponent, LegendComponent, TooltipComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import type { SummaryBucket } from "../calories";
import type { TreadmillData } from "../transport";
import {
  UnitSystem,
  distanceUnitLabel,
  formatDuration,
  kmToDisplayDistance,
  kmphToDisplaySpeed,
  speedUnitLabel,
} from "../units";

echarts.use([
  LineChart,
  BarChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  CanvasRenderer,
]);

export class ManagedChart {
  private instance: echarts.ECharts | null = null;
  private observer: ResizeObserver | null = null;
  private container: HTMLElement | null = null;

  mount(container: HTMLElement): echarts.ECharts {
    if (this.instance && this.container === container) {
      return this.instance;
    }
    this.dispose();
    this.container = container;
    this.instance = echarts.init(container);
    this.observer = new ResizeObserver(() => {
      this.instance?.resize();
    });
    this.observer.observe(container);
    return this.instance;
  }

  dispose() {
    this.observer?.disconnect();
    this.observer = null;
    this.instance?.dispose();
    this.instance = null;
    this.container = null;
  }
}

function getThemeColors(isDark: boolean) {
  return {
    text: isDark ? "#c8cdd6" : "#444854",
    muted: isDark ? "#7e8594" : "#767c8a",
    gridLine: isDark ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.08)",
    speedColor: isDark ? "#ff6b35" : "#d94816",
    distanceColor: isDark ? "#4ade80" : "#15803d",
    durationColor: isDark ? "#60a5fa" : "#2563eb",
    tooltipBg: isDark ? "#1a1d24" : "#ffffff",
    tooltipBorder: isDark ? "#2e3440" : "#e2e5ec",
  };
}

export function renderSessionChart(
  chartHolder: ManagedChart,
  container: HTMLElement,
  points: TreadmillData[],
  unit: UnitSystem,
  isDark: boolean
) {
  const chart = chartHolder.mount(container);
  const colors = getThemeColors(isDark);
  const sUnit = speedUnitLabel(unit);
  const dUnit = distanceUnitLabel(unit);

  const times = points.map((p) => formatDuration(p.elapsedTime));
  const speeds = points.map((p) => Number(kmphToDisplaySpeed(p.speed, unit).toFixed(2)));
  const distances = points.map((p) => Number(kmToDisplayDistance(p.distance, unit).toFixed(3)));

  chart.setOption({
    animationDuration: 300,
    backgroundColor: "transparent",
    tooltip: {
      trigger: "axis",
      backgroundColor: colors.tooltipBg,
      borderColor: colors.tooltipBorder,
      textStyle: { color: colors.text },
    },
    legend: {
      data: [`Speed (${sUnit})`, `Distance (${dUnit})`],
      textStyle: { color: colors.text },
      bottom: 0,
    },
    grid: { top: 28, left: 48, right: 52, bottom: 38 },
    xAxis: {
      type: "category",
      data: times,
      axisLabel: { color: colors.muted },
      axisLine: { lineStyle: { color: colors.gridLine } },
    },
    yAxis: [
      {
        type: "value",
        name: sUnit,
        position: "left",
        nameTextStyle: { color: colors.muted },
        axisLabel: { color: colors.muted },
        splitLine: { lineStyle: { color: colors.gridLine } },
      },
      {
        type: "value",
        name: dUnit,
        position: "right",
        nameTextStyle: { color: colors.muted },
        axisLabel: { color: colors.muted },
        splitLine: { show: false },
      },
    ],
    series: [
      {
        name: `Speed (${sUnit})`,
        type: "line",
        data: speeds,
        smooth: true,
        showSymbol: false,
        lineStyle: { width: 2.5, color: colors.speedColor },
        itemStyle: { color: colors.speedColor },
        areaStyle: {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: isDark ? "rgba(255,107,53,0.28)" : "rgba(217,72,22,0.18)" },
            { offset: 1, color: "rgba(255,107,53,0)" },
          ]),
        },
      },
      {
        name: `Distance (${dUnit})`,
        type: "line",
        data: distances,
        yAxisIndex: 1,
        smooth: true,
        showSymbol: false,
        lineStyle: { width: 2, type: "dashed", color: colors.distanceColor },
        itemStyle: { color: colors.distanceColor },
      },
    ],
  });
}

export function renderSummaryChart(
  chartHolder: ManagedChart,
  container: HTMLElement,
  buckets: SummaryBucket[],
  unit: UnitSystem,
  isDark: boolean
) {
  const chart = chartHolder.mount(container);
  const colors = getThemeColors(isDark);
  const dUnit = distanceUnitLabel(unit);

  const labels = buckets.map((b) => b.label);
  const distances = buckets.map((b) =>
    Number(kmToDisplayDistance(b.distanceKm, unit).toFixed(2))
  );
  const minutes = buckets.map((b) => Math.round(b.durationSec / 60));

  chart.setOption({
    animationDuration: 300,
    backgroundColor: "transparent",
    tooltip: {
      trigger: "axis",
      backgroundColor: colors.tooltipBg,
      borderColor: colors.tooltipBorder,
      textStyle: { color: colors.text },
    },
    legend: {
      data: [`Distance (${dUnit})`, "Duration (min)"],
      textStyle: { color: colors.text },
      bottom: 0,
    },
    grid: { top: 28, left: 48, right: 50, bottom: 38 },
    xAxis: {
      type: "category",
      data: labels,
      axisLabel: { color: colors.muted },
      axisLine: { lineStyle: { color: colors.gridLine } },
    },
    yAxis: [
      {
        type: "value",
        name: dUnit,
        position: "left",
        nameTextStyle: { color: colors.muted },
        axisLabel: { color: colors.muted },
        splitLine: { lineStyle: { color: colors.gridLine } },
      },
      {
        type: "value",
        name: "min",
        position: "right",
        nameTextStyle: { color: colors.muted },
        axisLabel: { color: colors.muted },
        splitLine: { show: false },
      },
    ],
    series: [
      {
        name: `Distance (${dUnit})`,
        type: "bar",
        data: distances,
        barMaxWidth: 26,
        itemStyle: { color: colors.speedColor, borderRadius: [4, 4, 0, 0] },
      },
      {
        name: "Duration (min)",
        type: "bar",
        data: minutes,
        yAxisIndex: 1,
        barMaxWidth: 26,
        itemStyle: { color: colors.durationColor, borderRadius: [4, 4, 0, 0] },
      },
    ],
  });
}
