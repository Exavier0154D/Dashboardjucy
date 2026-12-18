import {
  Component,
  NgZone,
  OnInit,
  OnDestroy,
  PLATFORM_ID,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  signal,
  untracked,
} from '@angular/core';
import { DecimalPipe, isPlatformBrowser } from '@angular/common';
import { MatAutocompleteModule } from '@angular/material/autocomplete';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatIconModule } from '@angular/material/icon';
import { MatButtonModule } from '@angular/material/button';
import { MatSelectModule } from '@angular/material/select';
import { coincideBusqueda } from '../../core/busqueda-texto';
import { DESPLEGABLES_SCROLL_PROVIDERS } from '../../core/desplegables-scroll';
import { mesActualEcuador } from '../../core/costos-calculos';

import { BaseChartDirective } from 'ng2-charts';
import { ChartConfiguration, ChartData } from 'chart.js';
import { SupabaseService } from '../../core/supabase.service';
import { SelectionService } from '../../core/selection.service';
import { Producto, Presentacion } from '../../models/producto.model';
import {
  CostosProduccionService,
  CostosPresentacion,
  resolverEmpaque,
} from '../../core/costos-produccion.service';
import {
  agregarCostosProduccion,
  calcularSerie,
  fechaHistoricaValida,
  CantidadMaterial,
  MaterialBase,
  PrecioMensual,
} from './historico-calculos';

export type MetricaHistorico = 'materia' | 'empaque' | 'total';

const ETIQUETAS_METRICA: Record<MetricaHistorico, { corta: string; serie: string }> = {
  materia: { corta: 'MP', serie: 'Materia prima USD/presentación' },
  empaque: { corta: 'Empaque', serie: 'Empaque y cartón USD/presentación' },
  total: { corta: 'MP + empaque', serie: 'Materia prima + empaque USD/presentación' },
};

@Component({
  selector: 'app-historico-costos',
  standalone: true,
  imports: [
    DecimalPipe,
    BaseChartDirective,
    MatAutocompleteModule,
    MatFormFieldModule,
    MatInputModule,
    MatIconModule,
    MatButtonModule,
    MatSelectModule,
  ],
  providers: [...DESPLEGABLES_SCROLL_PROVIDERS],
  templateUrl: './historico-costos.html',
  styleUrl: './historico-costos.css',
})
export class HistoricoCostos implements OnInit, OnDestroy {
  readonly modo = input<'materia' | 'producto'>('materia');
  /** Métrica con la que abre el gráfico en modo producto. */
  readonly metricaInicial = input<MetricaHistorico>('materia');
  readonly metrica = linkedSignal(() => this.metricaInicial());
  readonly opcionesMetrica: { valor: MetricaHistorico; texto: string }[] = [
    { valor: 'materia', texto: 'Materia prima' },
    { valor: 'empaque', texto: 'Empaque y cartón' },
    { valor: 'total', texto: 'MP + empaque' },
  ];
  /** Métrica efectiva: en modo materia siempre es el precio por kg. */
  readonly metricaActiva = computed<MetricaHistorico>(() =>
    this.modo() === 'producto' ? this.metrica() : 'materia',
  );
  readonly etiquetaMetrica = computed(() => ETIQUETAS_METRICA[this.metricaActiva()].corta);
  private readonly anioActual = mesActualEcuador().slice(0, 4);
  readonly anio = signal(this.anioActual);
  readonly producto = input<Producto | null>(null);
  readonly presentacion = input<Presentacion | null>(null);
  private readonly costosService = inject(CostosProduccionService);
  readonly costos = signal<CostosPresentacion | null>(null);
  readonly costosActuales = computed(() =>
    this.costos()?.presentacionId === this.presentacion()?.id ? this.costos() : null,
  );
  readonly sinFormula = computed(
    () =>
      this.modo() === 'producto' &&
      !!this.presentacion() &&
      this.presentacion()!.items.length === 0,
  );
  readonly hayRegistros = computed(
    () =>
      this.precios().length > 0 ||
      (this.costosActuales()?.manoObra.length ?? 0) > 0 ||
      (this.costosActuales()?.gastosIndirectos.length ?? 0) > 0,
  );
  private readonly db = inject(SupabaseService).client;
  private readonly selection = inject(SelectionService);
  private readonly navegador = isPlatformBrowser(inject(PLATFORM_ID));
  private readonly zona = inject(NgZone);
  readonly materiales = signal<MaterialBase[]>([]);
  private readonly precios = signal<PrecioMensual[]>([]);
  readonly ultimoMesPrecios = computed(
    () =>
      this.precios()
        .filter(
          (precio) => this.modo() !== 'materia' || precio.materia_prima_id === this.materiaId(),
        )
        .map((precio) => precio.mes)
        .sort()
        .at(-1) ?? '',
  );
  private readonly cantidades = signal<CantidadMaterial[]>([]);
  readonly materiaId = signal<number | null>(null);
  readonly textoMateria = signal('');
  private readonly filtroMateria = signal('');
  private seleccionInicializada = false;
  readonly materiasSelector = computed(() =>
    this.materiales().filter((m) => coincideBusqueda(this.filtroMateria(), m.nombre)),
  );
  readonly mostrarMateria = (valor: MaterialBase | string | null): string =>
    typeof valor === 'string' ? valor : (valor?.nombre ?? '');
  readonly desde = signal('');
  readonly hasta = signal('');
  readonly aniosDisponibles = computed(() =>
    [...new Set([this.anioActual, ...this.precios().map((precio) => precio.mes.slice(0, 4))])]
      .sort()
      .reverse(),
  );
  /** Doce meses del año activo, como primer día de cada mes. */
  readonly mesesAnio = computed(() =>
    Array.from(
      { length: 12 },
      (_, indice) => `${this.anio()}-${String(indice + 1).padStart(2, '0')}-01`,
    ),
  );
  readonly mesesDesde = computed(() =>
    this.modo() === 'materia' ? this.mesesAnio() : this.periodos(),
  );
  readonly mesesHasta = computed(() =>
    this.desde() ? this.mesesDesde().filter((mes) => mes >= this.desde()) : [],
  );
  private claveRangoMateria = '';
  seleccionarAnio(anio: string): void {
    if (this.aniosDisponibles().includes(anio)) this.anio.set(anio);
  }
  seleccionarMes(campo: 'desde' | 'hasta', mes: string): void {
    const meses = campo === 'desde' ? this.mesesDesde() : this.mesesHasta();
    if (!meses.includes(mes)) return;
    this[campo].set(mes);
    if (campo === 'desde' && this.hasta() && this.hasta() < mes) this.hasta.set('');
  }
  nombreMes(mes: string): string {
    const nombres = [
      'Enero',
      'Febrero',
      'Marzo',
      'Abril',
      'Mayo',
      'Junio',
      'Julio',
      'Agosto',
      'Septiembre',
      'Octubre',
      'Noviembre',
      'Diciembre',
    ];
    return nombres[Number(mes.slice(5, 7)) - 1];
  }
  etiquetaMes(mes: string): string {
    return `${this.nombreMes(mes)} ${mes.slice(0, 4)}`;
  }
  private sincronizarRangoMateria(): void {
    const clave = `${this.materiaId() ?? ''}:${this.anio()}`;
    if (clave === this.claveRangoMateria) return;
    this.claveRangoMateria = clave;
    this.desde.set('');
    this.hasta.set('');
  }
  readonly cargando = signal(true);
  readonly cargandoProducto = signal(false);
  readonly error = signal<string | null>(null);
  readonly errorProducto = signal<string | null>(null);
  private solicitud = 0;
  private temporizador: ReturnType<typeof setInterval> | null = null;
  private consultando = false;
  private destruido = false;

  /** Meses con registros, como primer día de cada mes. */
  readonly periodos = computed(() => {
    const ids = new Set(this.cantidades().map((c) => c.materia_prima_id));
    const fechas = this.precios()
      .filter((p) => this.modo() === 'materia' || ids.has(p.materia_prima_id))
      .map((p) => p.mes);
    if (this.modo() === 'producto') {
      const costos = this.costosActuales();
      fechas.push(...(costos?.manoObra ?? []).map((m) => m.mes));

      fechas.push(...(costos?.meses ?? []).map((m) => `${m}-01`));
    }
    return [...new Set(fechas)].sort();
  });
  readonly rangoInvalido = computed(
    () =>
      !fechaHistoricaValida(this.desde()) ||
      !fechaHistoricaValida(this.hasta()) ||
      this.desde() > this.hasta() ||
      !this.mesesDesde().includes(this.desde()) ||
      !this.mesesDesde().includes(this.hasta()),
  );
  readonly materiaActual = computed(
    () => this.materiales().find((m) => m.id === this.materiaId()) ?? null,
  );
  readonly errorCalculo = computed(() => {
    if (this.cargando() || this.modo() !== 'producto') return null;
    const ids = new Set(this.materiales().map((m) => m.id));
    return this.cantidades().some((c) => !ids.has(c.materia_prima_id))
      ? 'Un ingrediente no tiene precio base accesible. Revisa las materias primas y sus permisos de lectura.'
      : null;
  });
  readonly listo = computed(
    () =>
      !this.cargando() &&
      !this.cargandoProducto() &&
      !this.error() &&
      !this.errorProducto() &&
      !this.errorCalculo() &&
      !this.rangoInvalido() &&
      (this.modo() === 'materia'
        ? !!this.materiaActual()
        : !!this.producto() && !!this.presentacion() && this.cantidades().length > 0),
  );
  readonly serie = computed(() => {
    if (!this.listo()) return [];
    const cantidades =
      this.modo() === 'materia'
        ? [{ materia_prima_id: this.materiaId()!, kg: 1 }]
        : this.cantidades();
    return calcularSerie(
      this.mesesDesde().filter((mes) => mes >= this.desde() && mes <= this.hasta()),
      cantidades,
      this.materiales(),
      this.precios(),
      this.modo() === 'producto' ? this.presentacion() : null,
    );
  });
  /** Empaque vigente en cada mes de la serie. */
  readonly empaques = computed(() => {
    const costos = this.costosActuales();
    return costos ? this.serie().map((p) => resolverEmpaque(costos, p.fecha.slice(0, 7))) : [];
  });
  readonly avisosEmpaque = computed(() => ({
    empaqueEstimado: this.empaques().some((e) => e.empaqueEstimado),
    empaqueSinDato: this.empaques().some((e) => e.empaqueSinDato),
    cartonEstimado: this.empaques().some((e) => e.cartonEstimado),
    cartonSinDato: this.empaques().some((e) => e.cartonSinDato),
  }));
  readonly serieFinal = computed(() => {
    const costos = this.costosActuales();
    return this.modo() === 'producto' && costos
      ? this.serie().flatMap((punto, i) =>
          agregarCostosProduccion(
            [punto],
            this.empaques()[i].costoEmpaque,
            costos.manoObra,
            costos.gastosIndirectos,
            this.empaques()[i].costoCarton,
          ),
        )
      : [];
  });
  readonly puntosSinManoObra = computed(
    () => this.serieFinal().filter((p) => p.manoObra === null).length,
  );
  readonly puntosSinIndirectos = computed(
    () => this.serieFinal().filter((p) => p.indirectos === null).length,
  );
  /** Valores graficados según la métrica elegida. */
  readonly valores = computed(() => {
    const metrica = this.metricaActiva();
    return this.serie().map((p, i) => {
      if (metrica === 'materia') return p.costo;
      const e = this.empaques()[i];
      const empaque = (e?.costoEmpaque ?? 0) + (e?.costoCarton ?? 0);
      return metrica === 'empaque' ? empaque : p.costo + empaque;
    });
  });
  readonly resumen = computed(() => {
    const puntos = this.serie();
    const valores = this.valores();
    if (!puntos.length || valores.length !== puntos.length) return null;
    const inicial = valores[0],
      ultimo = valores[valores.length - 1];
    return {
      inicial,
      ultimo,
      diferencia: ultimo - inicial,
      porcentaje: inicial === 0 ? null : ((ultimo - inicial) / inicial) * 100,
      mesesBase: puntos.filter((p) => p.conBase > 0).length,
    };
  });
  readonly chartData = computed<ChartData<'line'>>(() => ({
    labels: this.serie().map((p) => this.etiquetaMes(p.fecha)),
    datasets: [
      {
        label:
          this.modo() === 'materia'
            ? 'Precio USD/kg'
            : ETIQUETAS_METRICA[this.metricaActiva()].serie,
        data: this.valores(),
        borderColor: '#2b8069',
        backgroundColor: (context) => {
          const area = context.chart.chartArea;
          const rgb = '43, 128, 105';
          if (!area) return `rgba(${rgb}, 0.12)`;
          const gradient = context.chart.ctx.createLinearGradient(0, area.top, 0, area.bottom);
          gradient.addColorStop(0, `rgba(${rgb}, 0.22)`);
          gradient.addColorStop(1, `rgba(${rgb}, 0.02)`);
          return gradient;
        },
        pointBackgroundColor: this.serie().map((p) =>
          p.conBase > 0 && this.metricaActiva() !== 'empaque' ? '#94a3b8' : '#2b8069',
        ),
        pointBorderColor: this.serie().map((p) =>
          p.conBase > 0 && this.metricaActiva() !== 'empaque' ? '#64748b' : '#2b8069',
        ),
        pointRadius: 3,
        pointHoverRadius: 6,
        pointHitRadius: 16,
        borderWidth: 2,
        tension: 0,
        stepped: 'before',
        fill: true,
        spanGaps: false,
      },
    ],
  }));
  readonly chartOptions = computed<ChartConfiguration<'line'>['options']>(() => {
    const valores = this.valores();
    const minimo = valores.length ? Math.min(...valores) : 0;
    const maximo = valores.length ? Math.max(...valores) : 0;
    const margen = Math.max((maximo - minimo) * 0.1, maximo * 0.01, 0.0001);
    return {
      responsive: true,
      maintainAspectRatio: false,
      animation:
        typeof window !== 'undefined' &&
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
          ? false
          : { duration: 450 },
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: {
          display: true,
          position: 'bottom',
          labels: { usePointStyle: true, padding: 22, color: '#64748b', font: { size: 11 } },
        },
        tooltip: {
          backgroundColor: '#194c3e',
          borderColor: '#98c9b9',
          borderWidth: 1,
          padding: 14,
          cornerRadius: 10,
          displayColors: false,
          callbacks: {
            label: (ctx) =>
              ctx.parsed.y === null
                ? `${ctx.dataset.label}: sin dato`
                : `${ctx.dataset.label}: $${Number(ctx.parsed.y).toFixed(4)}`,
            afterLabel: (ctx) => {
              const punto = this.serie()[ctx.dataIndex];
              if (!punto) return '';
              const actual = this.valores()[ctx.dataIndex];
              const anterior = this.valores()[ctx.dataIndex - 1];
              const cambio = anterior !== undefined ? actual - anterior : null;
              const variacion =
                cambio === null
                  ? ''
                  : `Cambio: ${cambio > 0 ? '+' : ''}$${cambio.toFixed(4)}${
                      anterior > 0
                        ? ` (${cambio > 0 ? '+' : ''}${((cambio / anterior) * 100).toFixed(2)} %)`
                        : ''
                    } respecto al mes anterior`;
              if (this.metricaActiva() === 'empaque') return [variacion].filter(Boolean);
              return [
                variacion,
                punto.conBase > 0 ? `${punto.conBase} materia(s) con precio base histórico` : '',
                punto.conAnterior
                  ? `${punto.conAnterior} materia(s) mantienen un precio anterior vigente`
                  : '',
                !punto.conBase && !punto.conAnterior ? 'Precios registrados en este mes' : '',
              ].filter(Boolean);
            },
          },
        },
      },
      scales: {
        x: {
          border: { display: false },
          grid: { display: false },
          title: { display: true, text: 'Mes' },
          ticks: { maxRotation: 45, autoSkip: true, maxTicksLimit: 12 },
        },
        y: {
          border: { display: false },
          grid: { color: '#eef2f6' },
          beginAtZero: false,
          min: Math.max(0, minimo - margen),
          max: maximo + margen,
          title: {
            display: true,
            text: this.modo() === 'materia' ? 'Precio (USD/kg)' : 'Costo (USD)',
          },
          ticks: {
            callback: (valor) =>
              `$${Number(valor).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`,
          },
        },
      },
    };
  });

  constructor() {
    effect(() => {
      if (this.modo() !== 'materia') return;
      this.anio();
      untracked(() => this.sincronizarRangoMateria());
    });
    effect((onCleanup) => {
      const modo = this.modo(),
        producto = this.producto(),
        presentacion = this.presentacion();
      const solicitud = ++this.solicitud;
      onCleanup(() => {
        if (this.solicitud === solicitud) this.solicitud++;
      });
      this.cantidades.set([]);
      this.costos.set(null);
      this.errorProducto.set(null);
      this.cargandoProducto.set(false);
      if (this.navegador && modo === 'producto' && producto && presentacion) {
        this.cargandoProducto.set(true);
        void this.cargarCantidades(presentacion.id, solicitud);
      }
    });
  }

  async ngOnInit(): Promise<void> {
    if (!this.navegador) return;
    await this.cargarDatos();
    if (!this.destruido)
      this.temporizador = this.zona.runOutsideAngular(() =>
        setInterval(() => {
          if (!document.hidden)
            this.zona.run(() => {
              void this.cargarDatos(true);
            });
        }, 15000),
      );
  }

  ngOnDestroy(): void {
    this.destruido = true;
    this.solicitud++;
    if (this.temporizador !== null) clearInterval(this.temporizador);
  }

  private async todasLasFilas(
    tabla: string,
    columnas: string,
    orden: string[],
  ): Promise<Record<string, unknown>[]> {
    const filas: Record<string, unknown>[] = [];
    let inicio = 0;
    while (true) {
      let consulta = this.db.from(tabla).select(columnas, { count: 'exact' });
      for (const columna of orden) consulta = consulta.order(columna);
      const { data, error, count } = await consulta.range(inicio, inicio + 499);
      if (error) throw error;
      if (data === null || count === null) throw new Error(`Respuesta incompleta de ${tabla}.`);
      const pagina = data as unknown as Record<string, unknown>[];
      filas.push(...pagina);
      inicio += pagina.length;
      if (inicio >= count) return filas;
      if (!pagina.length) throw new Error(`La lectura de ${tabla} se interrumpió.`);
    }
  }

  async cargarDatos(silencioso = false): Promise<void> {
    if (this.consultando || this.destruido) return;
    this.consultando = true;
    const solicitud = this.solicitud;
    const producto = this.producto(),
      presentacion = this.presentacion();
    const periodosAnteriores = this.periodos();
    const hastaAnterior = periodosAnteriores[periodosAnteriores.length - 1];
    if (!silencioso) this.cargando.set(true);
    this.error.set(null);
    try {
      const [materias, precios] = await Promise.all([
        this.todasLasFilas('materia_prima', 'id,nombre,costo_kg,costo_base_historico', ['id']),
        this.todasLasFilas('precio_mensual', 'materia_prima_id,mes,costo_kg', [
          'materia_prima_id',
          'mes',
        ]),
      ]);
      if (
        materias.some((m) => m['costo_kg'] == null) ||
        precios.some((p) => p['costo_kg'] == null)
      ) {
        throw new Error('Hay materias primas o registros mensuales sin precio.');
      }
      const materiales: MaterialBase[] = materias.map((m) => ({
        id: Number(m['id']),
        nombre: String(m['nombre']),
        costo_kg: Number(m['costo_base_historico'] ?? m['costo_kg']),
      }));
      const historicos: PrecioMensual[] = precios.map((p) => ({
        materia_prima_id: Number(p['materia_prima_id']),
        mes: String(p['mes']),
        costo_kg: Number(p['costo_kg']),
      }));
      if (
        materiales.some((m) => !Number.isFinite(m.costo_kg) || m.costo_kg < 0) ||
        historicos.some(
          (p) => !Number.isFinite(p.costo_kg) || p.costo_kg < 0 || !fechaHistoricaValida(p.mes),
        )
      ) {
        throw new Error('Hay precios o meses inválidos en Supabase.');
      }

      calcularSerie([], [], materiales, historicos);
      if (this.destruido) return;
      this.materiales.set(materiales.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es')));
      this.precios.set(historicos);
      if (!this.seleccionInicializada) {
        this.seleccionInicializada = true;
        const anterior =
          this.modo() === 'materia' ? this.selection.materiaPrimaHistoricoId() : null;
        const elegida = materiales.find((m) => m.id === anterior) ?? materiales[0];
        if (elegida) this.seleccionarMateria(elegida);
      } else if (this.materiaId() !== null && !materiales.some((m) => m.id === this.materiaId())) {
        this.limpiarSelectorMateria();
      } else if (this.materiaId() !== null) {
        this.textoMateria.set(materiales.find((m) => m.id === this.materiaId())!.nombre);
      }
      if (
        solicitud === this.solicitud &&
        this.modo() === 'producto' &&
        producto &&
        presentacion &&
        !this.cargandoProducto()
      ) {
        this.errorProducto.set(null);
        if (!silencioso) this.cargandoProducto.set(true);
        await this.cargarCantidades(presentacion.id, solicitud);
      }
      const periodos = this.periodos();
      if (this.modo() === 'producto') {
        if (!this.desde() || this.desde() === periodosAnteriores[0])
          this.desde.set(periodos[0] ?? '');
        if (!this.hasta() || this.hasta() === hastaAnterior)
          this.hasta.set(periodos[periodos.length - 1] ?? '');
      } else {
        this.sincronizarRangoMateria();
      }
    } catch (e) {
      if (!this.destruido && solicitud === this.solicitud) this.error.set(this.mensajeError(e));
    } finally {
      this.consultando = false;
      if (!this.destruido) this.cargando.set(false);
    }
  }

  private async cargarCantidades(presentacionId: number, solicitud: number): Promise<void> {
    try {
      const costos = await this.costosService.cargar(presentacionId);
      const filas: CantidadMaterial[] = [];
      let inicio = 0;
      while (true) {
        const { data, error, count } = await this.db
          .from('presentacion_item')
          .select('materia_prima_id,kg', { count: 'exact' })
          .eq('presentacion_id', presentacionId)
          .order('materia_prima_id')
          .range(inicio, inicio + 499);
        if (error) throw error;
        if (data === null || count === null)
          throw new Error('Respuesta incompleta de las cantidades del SKU.');
        for (const item of data) {
          if (item.kg == null || item.materia_prima_id == null)
            throw new Error('Hay ingredientes sin kg o sin ID.');
          const kg = Number(item.kg),
            id = Number(item.materia_prima_id);
          if (!Number.isFinite(kg) || kg < 0 || !Number.isSafeInteger(id) || id <= 0)
            throw new Error('Hay cantidades o IDs inválidos.');
          filas.push({ materia_prima_id: id, kg });
        }
        inicio += data.length;
        if (inicio >= count) break;
        if (!data.length) throw new Error('La lectura de ingredientes se interrumpió.');
      }
      if (!filas.length && !this.sinFormula())
        throw new Error('Esta presentación no tiene ingredientes registrados.');
      if (solicitud === this.solicitud && !this.destruido) {
        const anteriores = this.periodos();
        this.cantidades.set(filas);
        this.costos.set(costos);
        const fechas = this.periodos();
        if (!this.desde() || this.desde() === anteriores[0]) this.desde.set(fechas[0] ?? '');
        if (!this.hasta() || this.hasta() === anteriores[anteriores.length - 1]) {
          this.hasta.set(fechas[fechas.length - 1] ?? '');
        }
      }
    } catch (e) {
      if (solicitud === this.solicitud) this.errorProducto.set(this.mensajeError(e));
    } finally {
      if (solicitud === this.solicitud) this.cargandoProducto.set(false);
    }
  }

  prepararBusquedaMateria(): void {
    this.filtroMateria.set(this.textoMateria());
  }

  buscarMateria(valor: string): void {
    this.textoMateria.set(valor);
    this.filtroMateria.set(valor);

    this.materiaId.set(null);
    if (this.modo() === 'materia') this.sincronizarRangoMateria();
  }

  seleccionarMateria(materia: MaterialBase): void {
    this.materiaId.set(materia.id);
    this.textoMateria.set(materia.nombre);
    this.filtroMateria.set(materia.nombre);
    if (this.modo() === 'materia') this.selection.materiaPrimaHistoricoId.set(materia.id);
    if (this.modo() === 'materia') this.sincronizarRangoMateria();
  }

  restaurarSeleccionMateria(): void {
    if (this.modo() !== 'materia') return;
    const anterior = this.materiales().find(
      (m) => m.id === this.selection.materiaPrimaHistoricoId(),
    );
    if (anterior) this.seleccionarMateria(anterior);
  }

  limpiarSelectorMateria(): void {
    if (this.modo() === 'materia') this.selection.materiaPrimaHistoricoId.set(null);
    this.materiaId.set(null);
    this.textoMateria.set('');
    this.filtroMateria.set('');
    if (this.modo() === 'materia') this.sincronizarRangoMateria();
  }
  private mensajeError(e: unknown): string {
    return e && typeof e === 'object' && 'message' in e
      ? String(e.message)
      : 'No se pudo consultar el histórico.';
  }
}
