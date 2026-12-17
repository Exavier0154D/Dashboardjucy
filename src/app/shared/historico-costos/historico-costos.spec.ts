import { PLATFORM_ID } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TestbedHarnessEnvironment } from '@angular/cdk/testing/testbed';
import { MatSelectHarness } from '@angular/material/select/testing';
import { CostosProduccionService } from '../../core/costos-produccion.service';
import { SupabaseService } from '../../core/supabase.service';
import { HistoricoCostos } from './historico-costos';

describe('Precios mensuales del gráfico histórico', () => {
  async function crear(
    preciosAdicionales: { materia_prima_id: number; mes: string; costo_kg: number }[] = [],
  ) {
    const precios = [
      { materia_prima_id: 57, mes: '2026-01-01', costo_kg: 0.23 },
      { materia_prima_id: 57, mes: '2026-08-01', costo_kg: 0.29 },
      { materia_prima_id: 57, mes: '2026-09-01', costo_kg: 9 },
      { materia_prima_id: 57, mes: '2026-10-01', costo_kg: 0.24 },
      { materia_prima_id: 57, mes: '2026-12-01', costo_kg: 10 },
      ...preciosAdicionales,
    ];
    TestBed.configureTestingModule({
      imports: [HistoricoCostos],
      providers: [
        { provide: PLATFORM_ID, useValue: 'server' },
        { provide: CostosProduccionService, useValue: {} },
        {
          provide: SupabaseService,
          useValue: {
            client: {
              from: (tabla: string) => ({
                select: () => {
                  const consulta = {
                    order: () => consulta,
                    range: async () => {
                      const data =
                        tabla === 'precio_mensual'
                          ? precios
                          : [
                              {
                                id: 57,
                                nombre: 'Coco',
                                costo_kg: 0.35,
                                costo_base_historico: 0.25,
                              },
                              {
                                id: 58,
                                nombre: 'Toronja Blanca',
                                costo_kg: 0.8,
                                costo_base_historico: 0.8,
                              },
                            ];
                      return { data, count: data.length, error: null };
                    },
                  };
                  return consulta;
                },
              }),
            },
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(HistoricoCostos);
    await fixture.whenStable();
    await fixture.componentInstance.cargarDatos();
    return fixture;
  }

  it('muestra un punto por mes y conserva el último precio en los meses sin registro', async () => {
    const component = (await crear()).componentInstance;
    expect(component.ultimoMesPrecios()).toBe('2026-12-01');
    expect(component.periodos()).toEqual([
      '2026-01-01',
      '2026-08-01',
      '2026-09-01',
      '2026-10-01',
      '2026-12-01',
    ]);
    expect(component.desde()).toBe('');
    expect(component.hasta()).toBe('');
    component.seleccionarMes('desde', '2026-01-01');
    component.seleccionarMes('hasta', '2026-12-01');
    const costo = (fecha: string) => component.serie().find((p) => p.fecha === fecha)?.costo;
    expect(component.serie()).toHaveLength(12);
    expect(costo('2026-02-01')).toBe(0.23);
    expect(costo('2026-07-01')).toBe(0.23);
    expect(costo('2026-08-01')).toBe(0.29);
    expect(costo('2026-11-01')).toBe(0.24);
    expect(component.serie().at(-1)?.costo).toBe(10);
    expect(component.chartData().labels).toContain('Octubre 2026');
    component.limpiarSelectorMateria();
    expect(component.desde()).toBe('');
    expect(component.hasta()).toBe('');
  });

  it('limita los meses al año activo y ajusta Hasta al mover Desde', async () => {
    const fixture = await crear([
      { materia_prima_id: 57, mes: '2025-02-01', costo_kg: 0.2 },
      { materia_prima_id: 57, mes: '2025-03-01', costo_kg: 0.21 },
    ]);
    const component = fixture.componentInstance;
    fixture.detectChanges();
    const loader = TestbedHarnessEnvironment.loader(fixture);
    const selector = (id: string) =>
      loader.getHarness(MatSelectHarness.with({ selector: `#${id}` }));
    const anio = await selector('historico-anio');
    const desde = await selector('historico-mes-desde');
    const hasta = await selector('historico-mes-hasta');
    expect(await loader.getAllHarnesses(MatSelectHarness)).toHaveLength(3);
    expect(await desde.getValueText()).toBe('');
    expect(await hasta.isDisabled()).toBe(true);
    await desde.open();
    expect(await desde.getOptions()).toHaveLength(12);
    await desde.clickOptions({ text: 'Febrero 2026' });
    expect(component.desde()).toBe('2026-02-01');
    expect(await hasta.isDisabled()).toBe(false);
    await hasta.open();
    expect(await hasta.getOptions()).toHaveLength(11);
    await hasta.clickOptions({ text: 'Octubre 2026' });
    expect(component.hasta()).toBe('2026-10-01');
    component.seleccionarMes('desde', '2026-03-01');
    expect(component.hasta()).toBe('2026-10-01');
    component.seleccionarMes('desde', '2026-11-01');
    expect(component.hasta()).toBe('');
    component.seleccionarMes('hasta', '2026-10-01');
    expect(component.hasta()).toBe('');
    component.seleccionarMes('hasta', '2026-12-01');
    expect(component.resumen()?.ultimo).toBe(10);
    await anio.open();
    await anio.clickOptions({ text: '2025' });
    await fixture.whenStable();
    expect(component.desde()).toBe('');
    expect(component.hasta()).toBe('');
    component.seleccionarMes('desde', '2026-02-01');
    expect(component.desde()).toBe('');
    component.seleccionarMes('desde', '2025-02-01');
    component.seleccionarMes('hasta', '2025-03-01');
    expect(component.resumen()?.porcentaje).toBeCloseTo(5);
  });

  it('conserva la última materia elegida al abrir el buscador y actualizar los precios', async () => {
    const component = (await crear()).componentInstance;
    component.seleccionarMateria(component.materiales().find((m) => m.id === 58)!);
    component.prepararBusquedaMateria();
    expect(component.textoMateria()).toBe('Toronja Blanca');
    expect(component.materiaId()).toBe(58);
    expect(component.materiasSelector().map((m) => m.id)).toEqual([58]);
    await component.cargarDatos();
    expect(component.materiaId()).toBe(58);
    expect(component.textoMateria()).toBe('Toronja Blanca');
  });

  it('recupera la selección confirmada al cancelar una búsqueda y permite limpiarla explícitamente', async () => {
    const component = (await crear()).componentInstance;
    component.seleccionarMateria(component.materiales().find((m) => m.id === 58)!);
    component.buscarMateria('Coc');
    component.restaurarSeleccionMateria();
    expect(component.materiaId()).toBe(58);
    expect(component.textoMateria()).toBe('Toronja Blanca');
    component.limpiarSelectorMateria();
    component.restaurarSeleccionMateria();
    expect(component.materiaId()).toBeNull();
    expect(component.textoMateria()).toBe('');
  });

  it('recuerda la materia elegida al volver a crear la vista', async () => {
    const component = (await crear()).componentInstance;
    component.seleccionarMateria(component.materiales().find((m) => m.id === 58)!);
    const nuevaVista = TestBed.createComponent(HistoricoCostos);
    await nuevaVista.componentInstance.cargarDatos();
    expect(nuevaVista.componentInstance.materiaId()).toBe(58);
    expect(nuevaVista.componentInstance.textoMateria()).toBe('Toronja Blanca');
  });
});
