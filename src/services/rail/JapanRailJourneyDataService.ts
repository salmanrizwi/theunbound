import { RailStation, RailRoute, RailRate, RailMarkupRule, RailSeasonCalendarPeriod, JapanRailCommercialProduct } from '../../types/rail';
import { Product } from '../../types';
import { RAIL_SEASON_ADJUSTMENTS, determineRailSeason, resolveRailSeasonForDate } from '../../utils/railSeasonHelper';
import { INITIAL_RAIL_MARKUP_RULE } from '../../data/initialRailMarkup';
import { JapanRailStationRef } from '../../types/japanRailJourney';
import { AppDatabase } from '../db';
import { isRailProduct, isRailQuoteItem } from './railDetection';
export { isRailProduct, isRailQuoteItem };

export class JapanRailJourneyDataService {
  private static instance: JapanRailJourneyDataService;

  private constructor() {}

  public static getInstance(): JapanRailJourneyDataService {
    if (!JapanRailJourneyDataService.instance) {
      JapanRailJourneyDataService.instance = new JapanRailJourneyDataService();
    }
    return JapanRailJourneyDataService.instance;
  }

  public getAllStations(): RailStation[] {
    const list = AppDatabase.getInstance().getRailStations();
    return list.filter(s => s.active !== false);
  }

  public getStation(stationId: string): RailStation | undefined {
    if (!stationId) return undefined;
    const list = AppDatabase.getInstance().getRailStations();
    const clean = stationId.trim().toLowerCase();
    const stripped = clean.replace(/^stn-/, '').replace(/^jp-st-/, '');
    const codeMatch = stationId.match(/\(([A-Za-z0-9]{3})\)/);
    const extractedCode = codeMatch ? codeMatch[1].toLowerCase() : null;
    const nameBeforeParen = clean.split('(')[0].trim();
    return list.find(s =>
      s.stationId === stationId ||
      s.stationCode === stationId ||
      s.stationId.toLowerCase() === clean ||
      s.stationCode.toLowerCase() === clean ||
      s.stationCode.toLowerCase() === stripped ||
      (extractedCode && s.stationCode.toLowerCase() === extractedCode) ||
      s.stationId.toLowerCase() === `jp-st-${stripped}` ||
      (stripped === 'osaka' && s.stationId === 'JP-ST-SHIN-OSAKA') ||
      (nameBeforeParen === 'osaka' && s.stationId === 'JP-ST-SHIN-OSAKA') ||
      s.stationName.toLowerCase() === stripped ||
      s.stationName.toLowerCase() === nameBeforeParen
    );
  }

  public getStationRef(stationId: string): JapanRailStationRef {
    const station = this.getStation(stationId) || this.getAllStations()[0];
    if (!station) {
      return {
        stationId,
        stationCode: stationId,
        stationName: stationId,
        displayName: stationId,
        city: '',
        shinkansenLine: 'Tokaido'
      };
    }
    return {
      stationId: station.stationId,
      stationCode: station.stationCode,
      stationName: station.stationName,
      displayName: station.displayName,
      city: station.city,
      shinkansenLine: station.shinkansenLine
    };
  }

  public searchStations(query: string): RailStation[] {
    if (!query || !query.trim()) return this.getAllStations();
    const q = query.toLowerCase().trim();
    return this.getAllStations().filter(s => 
      s.stationName.toLowerCase().includes(q) ||
      s.stationCode.toLowerCase().includes(q) ||
      s.displayName.toLowerCase().includes(q) ||
      s.city.toLowerCase().includes(q) ||
      (s.stationNameLocal && s.stationNameLocal.toLowerCase().includes(q)) ||
      (s.prefecture && s.prefecture.toLowerCase().includes(q)) ||
      (s.regionName && s.regionName.toLowerCase().includes(q)) ||
      (s.railOperator && s.railOperator.toLowerCase().includes(q)) ||
      (s.shinkansenLine && s.shinkansenLine.toLowerCase().includes(q)) ||
      (s.searchAliases && s.searchAliases.some(a => a.toLowerCase().includes(q)))
    );
  }

  public getAllRoutes(): RailRoute[] {
    const list = AppDatabase.getInstance().getRailRoutes();
    return list.filter(r => r.active !== false);
  }

  public getRoute(originId: string, destinationId: string): RailRoute | undefined {
    const originStation = this.getStation(originId);
    const destStation = this.getStation(destinationId);
    const resolvedOriginId = originStation?.stationId || originId;
    const resolvedDestId = destStation?.stationId || destinationId;
    if (!resolvedOriginId || !resolvedDestId || resolvedOriginId === resolvedDestId) {
      return undefined;
    }

    const list = AppDatabase.getInstance().getRailRoutes();
    const exact = list.find(
      r => r.originStationId === resolvedOriginId && r.destinationStationId === resolvedDestId
    );
    if (exact) {
      return exact.active !== false ? exact : undefined;
    }
    return list.find(
      r =>
        r.originStationId === resolvedDestId &&
        r.destinationStationId === resolvedOriginId &&
        r.active !== false
    );
  }

  public getMasterRailProducts(): Product[] {
    const prods = AppDatabase.getInstance().getProducts();
    return prods.filter(p => 
      p.id === 'RAIL-JP-ORD-RESERVED' || 
      p.id === 'RAIL-JP-GREEN-RESERVED' || 
      p.category === 'Rail'
    );
  }

  public getCommercialProducts(): JapanRailCommercialProduct[] {
    return AppDatabase.getInstance().getJapanRailCommercialProducts();
  }

  public getCommercialProduct(idOrCode: string): JapanRailCommercialProduct | undefined {
    return AppDatabase.getInstance().getJapanRailCommercialProductById(idOrCode);
  }

  public getRailProduct(productId: string): Product | undefined {
    return AppDatabase.getInstance().getProductById(productId);
  }

  public getMarkupRule(): RailMarkupRule {
    return AppDatabase.getInstance().getRailMarkupRule() || INITIAL_RAIL_MARKUP_RULE;
  }

  public getSeasonCalendar(): RailSeasonCalendarPeriod[] {
    return AppDatabase.getInstance().getRailSeasons();
  }

  public getSeasonAdjustments() {
    return RAIL_SEASON_ADJUSTMENTS;
  }

  public determineSeason(dateStr: string) {
    const seasons = this.getSeasonCalendar();
    return determineRailSeason(dateStr, seasons);
  }

  public resolveSeasonDetails(dateStr: string) {
    const seasons = this.getSeasonCalendar();
    return resolveRailSeasonForDate(dateStr, seasons);
  }

  public getRatesForRoute(originId: string, destinationId: string): RailRate[] {
    const originStation = this.getStation(originId);
    const destStation = this.getStation(destinationId);
    const resolvedOriginId = originStation?.stationId || originId;
    const resolvedDestId = destStation?.stationId || destinationId;
    const rates = AppDatabase.getInstance().getRailRates();
    return rates
      .filter(
        r =>
          ((r.originStationId === resolvedOriginId && r.destinationStationId === resolvedDestId) ||
            (r.originStationId === resolvedDestId && r.destinationStationId === resolvedOriginId)) &&
          r.active !== false
      )
      .sort((a, b) => {
        const exactA = a.originStationId === resolvedOriginId && a.destinationStationId === resolvedDestId ? 1 : 0;
        const exactB = b.originStationId === resolvedOriginId && b.destinationStationId === resolvedDestId ? 1 : 0;
        return exactB - exactA;
      });
  }
}

export const japanRailJourneyDataService = JapanRailJourneyDataService.getInstance();

