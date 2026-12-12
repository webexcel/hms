import axios from 'axios';

const api = axios.create({
  baseURL: (import.meta.env.VITE_API_URL || '') + '/api/v1',
  headers: { 'Content-Type': 'application/json' },
  withCredentials: true,
});

let accessToken = null;

export function setAccessToken(token) {
  accessToken = token;
}

export function getAccessToken() {
  return accessToken;
}

api.interceptors.request.use((config) => {
  if (accessToken) {
    config.headers.Authorization = `Bearer ${accessToken}`;
  }
  return config;
});

let isRefreshing = false;
let failedQueue = [];
let redirectingToLogin = false;

// Session is no longer valid (token invalid/expired and refresh failed, user deactivated, etc.):
// drop the token and send the user to the login page, remembering where they were.
function redirectToLogin() {
  accessToken = null;
  if (redirectingToLogin) return;
  const { pathname, search } = window.location;
  if (pathname === '/login') return;
  redirectingToLogin = true;
  try { sessionStorage.setItem('postLoginRedirect', pathname + search); } catch { /* ignore */ }
  window.location.replace('/login?expired=1');
}

// While the page is being redirected, keep failed calls pending so screens don't flash error toasts
const pendingForever = () => new Promise(() => {});

function processQueue(error, token = null) {
  failedQueue.forEach(prom => {
    if (error) prom.reject(error);
    else prom.resolve(token);
  });
  failedQueue = [];
}

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;

    // Don't retry refresh or login requests
    if (originalRequest.url?.includes('/auth/refresh') || originalRequest.url?.includes('/auth/login')) {
      return Promise.reject(error);
    }

    if (error.response?.status === 401 && originalRequest._retry) {
      // Still unauthorized even with a freshly refreshed token
      redirectToLogin();
      return pendingForever();
    }

    if (error.response?.status === 401 && !originalRequest._retry) {
      if (isRefreshing) {
        return new Promise((resolve, reject) => {
          failedQueue.push({ resolve, reject });
        }).then(token => {
          originalRequest._retry = true;
          originalRequest.headers.Authorization = `Bearer ${token}`;
          return api(originalRequest);
        }, () => pendingForever());
      }

      originalRequest._retry = true;
      isRefreshing = true;

      try {
        const { data } = await axios.post(api.defaults.baseURL + '/auth/refresh', {}, { withCredentials: true });
        accessToken = data.accessToken;
        processQueue(null, data.accessToken);
        originalRequest.headers.Authorization = `Bearer ${data.accessToken}`;
        return api(originalRequest);
      } catch (refreshError) {
        processQueue(refreshError, null);
        // Refresh failed → the session is gone: go to the login page
        if (window.location.pathname === '/login') return Promise.reject(refreshError);
        redirectToLogin();
        return pendingForever();
      } finally {
        isRefreshing = false;
      }
    }
    return Promise.reject(error);
  }
);

export default api;
