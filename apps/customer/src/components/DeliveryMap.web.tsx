import { Children, cloneElement, createContext, isValidElement, forwardRef, useCallback, useContext, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from 'react';
import { Draggable, Map, Overlay, type PigeonProps, type TileComponentProps } from 'pigeon-maps';
import { useT } from '../i18n';

const MIN_ZOOM = 1;
const MAX_ZOOM = 18;
const zoomButtonStyle = {
  width: 44, height: 44, border: '1px solid #c3cec6', borderRadius: 8, background: '#fffdf8',
  color: '#173633', fontSize: 22, lineHeight: 1, cursor: 'pointer',
};

type Point = [number, number];
type Coordinate = { latitude: number; longitude: number };
export type Region = Coordinate & { latitudeDelta: number; longitudeDelta: number };
type CoordinateEvent = { nativeEvent: { coordinate: Coordinate } };
type MapHandle = {
  animateToRegion: (region: Region) => void;
  fitToCoordinates: (coordinates: Coordinate[], options: { edgePadding: Padding }) => void;
};
type Padding = { top: number; right: number; bottom: number; left: number };

const TileFailures = createContext<(key: string, failed: boolean) => void>(() => {});

function StreetTile({ tile, tileLoaded }: TileComponentProps) {
  const report = useContext(TileFailures);
  const [failedUrl, setFailedUrl] = useState('');
  const failed = failedUrl === tile.url;
  useEffect(() => {
    if (!failed || !tile.active) return;
    report(tile.key, true);
    return () => report(tile.key, false);
  }, [failed, report, tile.active, tile.key]);
  const style = { position: 'absolute' as const, left: tile.left, top: tile.top,
    width: tile.width, height: tile.height, willChange: 'transform', transformOrigin: 'top left' };
  if (failed) return <span data-street-tile="unavailable" aria-hidden style={{ ...style, backgroundColor: '#e2ebe6' }} />;
  return <img data-street-tile={tile.active ? 'active' : 'previous'} src={tile.url} srcSet={tile.srcSet} alt=""
    loading="lazy" draggable={false} onLoad={tileLoaded} onError={() => { setFailedUrl(tile.url); tileLoaded(); }}
    style={style} />;
}

const pointOf = ({ latitude, longitude }: Coordinate): Point => [latitude, longitude];
const eventAt = ([latitude, longitude]: Point): CoordinateEvent => ({ nativeEvent: { coordinate: { latitude, longitude } } });

/** Latitude as a fraction of the complete Web Mercator world, measured from north. */
function mercatorY(latitude: number) {
  const radians = Math.max(-85.0511, Math.min(85.0511, latitude)) * Math.PI / 180;
  return (1 - Math.asinh(Math.tan(radians)) / Math.PI) / 2;
}

interface MapProps {
  initialRegion: Region;
  children?: ReactNode;
  onPress?: (event: CoordinateEvent) => void;
  onPanDrag?: () => void;
}

/** Address selection and live order tracking share the same interactive web map. */
const DeliveryMap = forwardRef<MapHandle, MapProps>(function DeliveryMap({ initialRegion, children, onPress, onPanDrag }, ref) {
  const t = useT();
  const container = useRef<HTMLDivElement>(null);
  const [center, setCenter] = useState<Point>(() => pointOf(initialRegion));
  const [zoom, setZoom] = useState(14);
  const adjustZoom = (delta: number) => {
    onPanDrag?.();
    setZoom(level => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, level + delta)));
  };
  const [attempt, setAttempt] = useState(0);
  const [missing, setMissing] = useState<Set<string>>(() => new Set());
  const unavailable = missing.size > 0;
  const report = useCallback((key: string, failed: boolean) => setMissing(previous => {
    if (previous.has(key) === failed) return previous;
    const next = new Set(previous);
    if (failed) next.add(key); else next.delete(key);
    return next;
  }), []);
  const retry = useCallback(() => { setMissing(new Set()); setAttempt(n => n + 1); }, []);
  useEffect(() => {
    if (!unavailable) return;
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [unavailable, retry]);

  useImperativeHandle(ref, () => ({
    animateToRegion(region) {
      setCenter(pointOf(region));
      setZoom(onPress && region.latitudeDelta <= 0.006 ? 16 : 14);
    },
    fitToCoordinates(coordinates, { edgePadding }) {
      const box = container.current?.getBoundingClientRect();
      if (!coordinates.length || !box?.width || !box.height) return;
      const latitudes = coordinates.map(point => point.latitude);
      const longitudes = coordinates.map(point => point.longitude);
      const north = Math.max(...latitudes), south = Math.min(...latitudes);
      const west = Math.min(...longitudes), east = Math.max(...longitudes);
      const width = Math.max(1, box.width - edgePadding.left - edgePadding.right);
      const height = Math.max(1, box.height - edgePadding.top - edgePadding.bottom);
      const scaleX = width / (256 * Math.max((east - west) / 360, 0.000001));
      const scaleY = height / (256 * Math.max(mercatorY(south) - mercatorY(north), 0.000001));
      setCenter([(north + south) / 2, (east + west) / 2]);
      setZoom(Math.max(MIN_ZOOM, Math.min(17, Math.floor(Math.log2(Math.min(scaleX, scaleY))))));
    },
  }), []);

  return (
    <div ref={container} style={{ position: 'absolute', inset: 0, direction: 'ltr' }}
      onPointerMoveCapture={event => { if (event.buttons === 1) onPanDrag?.(); }}>
      <TileFailures.Provider value={report}>
      <Map key={attempt} center={center} zoom={zoom} minZoom={MIN_ZOOM} maxZoom={MAX_ZOOM} tileComponent={StreetTile}
        onBoundsChanged={bounds => { setCenter(bounds.center); setZoom(bounds.zoom); }}
        onClick={({ pixel, latLng }) => {
          if (!onPress) return;
          const bounds = container.current?.getBoundingClientRect();
          const loadedAtTap = !unavailable || bounds && document.elementsFromPoint(bounds.left + pixel[0], bounds.top + pixel[1]).some(node =>
            node instanceof HTMLImageElement && node.dataset.streetTile === 'active' && node.complete && node.naturalWidth > 0);
          if (loadedAtTap) onPress(eventAt(latLng));
        }}>
        {Children.map(children, child => {
          if (!isValidElement<MarkerProps>(child) || child.type !== Marker) return child;
          return cloneElement(child, {
            anchor: pointOf(child.props.coordinate),
            offset: child.props.draggable ? [10, 10] : [17, 17],
            pinEditingPaused: unavailable,
          });
        })}
      </Map>
      </TileFailures.Provider>
      <div style={{ position: 'absolute', left: 8, top: onPress ? 8 : 'calc(env(safe-area-inset-top, 0px) + 58px)',
        display: 'flex', flexDirection: 'column', gap: 2 }}>
        <button type="button" aria-label={t('map.zoomIn')} disabled={zoom >= MAX_ZOOM}
          onClick={() => adjustZoom(1)} style={zoomButtonStyle}>+</button>
        <button type="button" aria-label={t('map.zoomOut')} disabled={zoom <= MIN_ZOOM}
          onClick={() => adjustZoom(-1)} style={zoomButtonStyle}>−</button>
      </div>
      {unavailable && <div data-testid="street-map-fallback" dir="auto" style={{ position: 'absolute', top: 8,
        right: 8, maxWidth: 'calc(100% - 72px)', boxSizing: 'border-box', backgroundColor: '#fffdf8', color: '#173633',
        border: '1px solid #c3cec6', borderRadius: 10, padding: '4px 10px', fontFamily: 'system-ui, sans-serif',
        fontSize: 13, lineHeight: 1.35, display: 'flex', alignItems: 'center', gap: 8 }}>
        <span role="status">{t(onPress ? 'address.streetMapUnavailable' : 'order.streetMapUnavailable')}</span>
        <button type="button" onClick={retry} style={{ color: '#174c3a', font: 'inherit', fontWeight: 700,
          minHeight: 44, minWidth: 44, border: 0, background: 'transparent', cursor: 'pointer' }}>{t('common.retry')}</button>
      </div>}
    </div>
  );
});

interface MarkerProps extends PigeonProps {
  coordinate: Coordinate;
  children?: ReactNode;
  draggable?: boolean;
  pinEditingPaused?: boolean;
  onDragEnd?: (event: CoordinateEvent) => void;
  pinColor?: string;
}

export function Marker({ coordinate, children, draggable, pinEditingPaused, onDragEnd, pinColor, ...overlay }: MarkerProps) {
  const anchor = pointOf(coordinate);
  if (draggable) {
    const pin = <span data-testid="address-map-pin" style={{ display: 'block', width: 20, height: 20, borderRadius: '50%', background: pinColor,
      border: '2px solid white', boxSizing: 'border-box', boxShadow: '0 1px 4px #555', cursor: pinEditingPaused ? 'default' : 'grab' }} />;
    if (pinEditingPaused) return <Overlay {...overlay} anchor={anchor} offset={[10, 10]}>{pin}</Overlay>;
    return (
      <Draggable {...overlay} anchor={anchor} offset={[10, 10]} onDragEnd={point => onDragEnd?.(eventAt(point))}>
        {pin}
      </Draggable>
    );
  }
  return <Overlay {...overlay} anchor={anchor} offset={[17, 17]}>{children}</Overlay>;
}

export default DeliveryMap;
