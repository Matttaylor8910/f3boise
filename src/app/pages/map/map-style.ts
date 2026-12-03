/**
 * Google's road map restyled for the app's dark theme, so the map doesn't
 * glare beside dark panels. Light mode uses the stock map.
 */
export const DARK_MAP_STYLE: google.maps.MapTypeStyle[] = [
  {elementType: 'geometry', stylers: [{color: '#1b212b'}]},
  {elementType: 'labels.text.stroke', stylers: [{color: '#141920'}]},
  {elementType: 'labels.text.fill', stylers: [{color: '#8b95a5'}]},
  {
    featureType: 'administrative',
    elementType: 'geometry.stroke',
    stylers: [{color: '#343c49'}],
  },
  {
    featureType: 'administrative.locality',
    elementType: 'labels.text.fill',
    stylers: [{color: '#c3cad6'}],
  },
  {featureType: 'poi', elementType: 'labels', stylers: [{visibility: 'off'}]},
  {
    featureType: 'poi.park',
    elementType: 'geometry',
    stylers: [{color: '#1c2a26'}],
  },
  {
    featureType: 'poi.park',
    elementType: 'labels.text.fill',
    stylers: [{color: '#6f9482'}, {visibility: 'on'}],
  },
  {
    featureType: 'landscape.natural',
    elementType: 'geometry',
    stylers: [{color: '#1a2026'}],
  },
  {featureType: 'road', elementType: 'geometry', stylers: [{color: '#2c3440'}]},
  {
    featureType: 'road',
    elementType: 'geometry.stroke',
    stylers: [{color: '#1f252e'}],
  },
  {
    featureType: 'road',
    elementType: 'labels.text.fill',
    stylers: [{color: '#8e98a8'}],
  },
  {
    featureType: 'road.highway',
    elementType: 'geometry',
    stylers: [{color: '#3d4757'}],
  },
  {
    featureType: 'road.highway',
    elementType: 'geometry.stroke',
    stylers: [{color: '#1f252e'}],
  },
  {
    featureType: 'road.highway',
    elementType: 'labels.text.fill',
    stylers: [{color: '#b3bcc9'}],
  },
  {featureType: 'transit', stylers: [{visibility: 'off'}]},
  {featureType: 'water', elementType: 'geometry', stylers: [{color: '#0f151c'}]},
  {
    featureType: 'water',
    elementType: 'labels.text.fill',
    stylers: [{color: '#566173'}],
  },
];
