import { TestBed } from '@angular/core/testing';
import { calcularEmpaque, calcularEmpaquesPorMes } from './costos-calculos';
import { CostosProduccionService, resolverEmpaque } from './costos-produccion.service';
import { SupabaseService } from './supabase.service';
import { requiereCarton, tiposEmpaqueRequeridos } from '../models/empaque.model';

const productoCoco = { categoria: 'Agua de Coco', variante: 'Original' };
const fila = (tipo: string, costo: number, estado = 'confirmado', presentacion_id = 1) => ({
  presentacion_id,
  tipo,
  costo,
  estado,
});
const base = () => [fila('Botella', 0.1), fila('Tap', 0.02), fila('Etiqueta', 0.03)];

describe('Cartón por presentación', () => {
  it('lo aplica solo a aguas de coco y lácteos', () => {
    for (const producto of [
      productoCoco,
      { categoria: 'Lacteos', variante: 'Café Frio' },
    ]) {
      expect(requiereCarton(producto)).toBe(true);
      expect(tiposEmpaqueRequeridos(producto)).toContain('Cartón');
    }
    expect(requiereCarton({ categoria: 'Limonada', variante: 'Original' })).toBe(false);
    expect(requiereCarton({ categoria: 'Jugos y Zumo', variante: 'De Naranja' })).toBe(false);
    for (const producto of [
      { categoria: 'Jugos y Zumo', variante: 'De Coco' },
      { categoria: 'Limonada', variante: 'Con Coco' },
      { categoria: 'Naranja', variante: 'Jugo - Original' },
      { categoria: 'Nectar', variante: 'Mango' },
      { categoria: 'Bebida', variante: 'Durazno B.' },
      { categoria: 'P. Temporales y Salsa', variante: 'Guacamole' },
    ]) {
      expect(requiereCarton(producto)).toBe(false);
      expect(tiposEmpaqueRequeridos(producto)).not.toContain('Cartón');
    }
  });

  it('suma el cartón una sola vez al costo unitario del SKU', () => {
    const resumen = calcularEmpaque(
      [...base(), fila('Cartón', 0.2), fila('Cartón', 9, 'confirmado', 2)],
      1,
      0.355,
      tiposEmpaqueRequeridos(productoCoco),
    );
    expect(resumen.costo).toBeCloseTo(0.15);
    expect(resumen.carton).toBeCloseTo(0.2 / 12);
    expect(resumen.costo + resumen.carton).toBeCloseTo(0.15 + 0.2 / 12);
    expect(resumen.sinDato).toBe(false);
    expect(resumen.estimado).toBe(false);
  });

  it('mantiene pendiente un cartón faltante o sin dato, pero permite un cero confirmado', () => {
    const requeridos = tiposEmpaqueRequeridos(productoCoco);
    expect(calcularEmpaque(base(), 1, 0.355, requeridos).cartonSinDato).toBe(true);
    expect(calcularEmpaque(base(), 1, 0.355, requeridos).sinDato).toBe(false);
    expect(
      calcularEmpaque([...base(), fila('Cartón', 0, 'sin_dato')], 1, 0.355, requeridos)
        .cartonSinDato,
    ).toBe(true);
    expect(
      calcularEmpaque([...base(), fila('Cartón', 0)], 1, 0.355, requeridos).cartonSinDato,
    ).toBe(false);
  });

  it('un cartón no oculta la falta de etiqueta y no se exige a otros productos', () => {
    expect(
      calcularEmpaque([fila('Botella', 0.1), fila('Tap', 0.02), fila('Cartón', 0.2)], 1, 0.355)
        .sinDato,
    ).toBe(true);
    expect(calcularEmpaque(base(), 1, 0.355).sinDato).toBe(false);
  });

  it('rechaza cartones duplicados o con precios inválidos', () => {
    expect(() =>
      calcularEmpaque([...base(), fila('Cartón', 0.2), fila('Cartón', 0.2)], 1, 0.355),
    ).toThrow(/duplicado/);
    expect(() => calcularEmpaque([...base(), fila('Cartón', -0.2)], 1, 0.355)).toThrow(
      /costo válido/,
    );
  });

  it('distingue las referencias y pendientes de cartón de los del empaque', () => {
    const resumen = calcularEmpaque([...base(), fila('Cartón', 0.2, 'referencia_producto')], 1, 1);
    expect(resumen.estimado).toBe(false);
    expect(resumen.cartonEstimado).toBe(true);
    expect(resumen.cartonAplica).toBe(true);
    expect(calcularEmpaque(base(), 1, 1).cartonAplica).toBe(false);
    expect(calcularEmpaque(base(), 1, 1).carton).toBe(0);
  });
});

describe('Empaque mensual', () => {
  it('cambia solo el tipo actualizado y conserva los demás precios', () => {
    const meses = calcularEmpaquesPorMes(
      base(),
      [
        { tipo: 'Tap', mes: '2026-05-01', costo: 0.05 },
        { tipo: 'Botella', mes: '2026-03-01', costo: 0.2 },
      ],
      1,
      0.355,
    );
    expect(meses.map((m) => m.mes)).toEqual(['2026-03', '2026-05']);
    expect(meses[0].costo).toBeCloseTo(0.25);
    expect(meses[1].costo).toBeCloseTo(0.28);
  });

  it('completa un tipo sin dato y rechaza meses inválidos o duplicados', () => {
    const filas = [fila('Botella', 0, 'sin_dato'), fila('Tap', 0.02), fila('Etiqueta', 0.03)];
    const marzo = { tipo: 'Botella', mes: '2026-03-01', costo: 0.1 };
    expect(calcularEmpaquesPorMes(filas, [marzo], 1, 0.355)[0].sinDato).toBe(false);
    expect(() =>
      calcularEmpaquesPorMes(filas, [{ ...marzo, mes: '2026-03-08' }], 1, 0.355),
    ).toThrow(/primer día/);
    expect(() => calcularEmpaquesPorMes(filas, [marzo, marzo], 1, 0.355)).toThrow(/duplicado/);
  });

  it('lee empaque_mensual y usa base, mes exacto o último anterior', async () => {
    const tablas: Record<string, unknown[]> = {
      empaque: [...base(), fila('Cartón', 0.12)],
      empaque_mensual: [
        { presentacion_id: 1, tipo: 'Botella', mes: '2026-03-01', costo: '0.2' },
        { presentacion_id: 1, tipo: 'Cartón', mes: '2026-06-01', costo: '0.24' },
      ],
    };
    const ordenes: Record<string, string[]> = {};
    const from = (tabla: string) => {
      const data = tablas[tabla] ?? [];
      const consulta = {
        select: () => consulta,
        eq: () => consulta,
        order: (columna: string) => {
          (ordenes[tabla] ??= []).push(columna);
          return consulta;
        },
        range: async () => ({ data, count: data.length, error: null }),
        single: async () => ({ data: { litros: 0.355, producto: productoCoco }, error: null }),
      };
      return consulta;
    };
    TestBed.configureTestingModule({
      providers: [{ provide: SupabaseService, useValue: { client: { from } } }],
    });
    const costos = await TestBed.inject(CostosProduccionService).cargar(1);
    expect(ordenes['empaque_mensual']).toEqual(['mes', 'tipo']);
    expect(costos.meses).toContain('2026-06');
    const en = (mes: string) => resolverEmpaque(costos, mes);
    expect(en('').costoEmpaque).toBeCloseTo(0.15);
    expect(en('2026-02').costoEmpaque).toBeCloseTo(0.15);
    expect(en('2026-03').costoEmpaque).toBeCloseTo(0.25);
    expect(en('2026-05').costoCarton).toBeCloseTo(0.01);
    expect(en('2026-12').costoEmpaque).toBeCloseTo(0.25);
    expect(en('2026-12').costoCarton).toBeCloseTo(0.02);
  });
});
