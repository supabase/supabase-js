export const httpEndpointURL = (socketUrl: string): string => {
  const wsUrl = new URL(socketUrl)

  wsUrl.protocol = wsUrl.protocol.replace(/^ws/i, 'http')

  wsUrl.pathname = wsUrl.pathname
    .replace(/\/+$/, '') // remove all trailing slashes
    .replace(/\/socket\/websocket$/i, '') // remove the socket/websocket path
    .replace(/\/socket$/i, '') // remove the socket path
    .replace(/\/websocket$/i, '') // remove the websocket path

  if (wsUrl.pathname === '' || wsUrl.pathname === '/') {
    wsUrl.pathname = '/api/broadcast'
  } else {
    wsUrl.pathname = wsUrl.pathname + '/api/broadcast'
  }

  return wsUrl.href
}
