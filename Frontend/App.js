import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  BackHandler,
  Image,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as ImagePicker from 'expo-image-picker';
import * as Location from 'expo-location';
import {
  Feather,
  Ionicons,
  MaterialCommunityIcons,
  MaterialIcons,
} from '@expo/vector-icons';
import seedData from './db.json';

const STORAGE_KEY = 'crowd-source-issue-management-v2';
const mapPreview =
  'https://images.unsplash.com/photo-1524661135-423995f22d0b?auto=format&fit=crop&w=1200&q=80';

const fallbackMediaByCategory = {
  Road: 'https://images.unsplash.com/photo-1503376780353-7e6692767b70?auto=format&fit=crop&w=1200&q=80',
  Sanitation:
    'https://images.unsplash.com/photo-1532996122724-e3c354a0b15b?auto=format&fit=crop&w=1200&q=80',
  Electricity:
    'https://images.unsplash.com/photo-1473341304170-971dccb5ac1e?auto=format&fit=crop&w=1200&q=80',
  Water: 'https://images.unsplash.com/photo-1502303756762-a48d7c6a26b3?auto=format&fit=crop&w=1200&q=80',
  'Public Safety':
    'https://images.unsplash.com/photo-1515263487990-61b07816b324?auto=format&fit=crop&w=1200&q=80',
  Other: 'https://images.unsplash.com/photo-1516321497487-e288fb19713f?auto=format&fit=crop&w=1200&q=80',
};

const reportCategories = [
  'Potholes',
  'Road Damage',
  'Waste',
  'Street Light',
  'Water Leak',
  'Graffiti',
];

function cloneSeed() {
  return JSON.parse(JSON.stringify(seedData));
}

function mergeUsersFromSeed(data) {
  const seedUsers = seedData.users || [];
  const existingUsers = data.users || [];

  const users = seedUsers.map((seedUser) => {
    const existingUser = existingUsers.find((user) => user.id === seedUser.id);
    return {
      ...seedUser,
      ...existingUser,
      username: seedUser.username,
      email: seedUser.email,
      phone: seedUser.phone,
      password: seedUser.password,
      homeLocation: existingUser?.homeLocation || seedUser.homeLocation,
    };
  });

  return {
    ...data,
    users,
  };
}

function removeGeneratedData(data) {
  const generatedIssueIds = new Set([
    'issue-1002',
    'issue-1003',
    'issue-1004',
    'issue-1005',
    'issue-1006',
  ]);
  const generatedNotificationIds = new Set(['note-2', 'note-3', 'note-4']);

  return {
    ...data,
    issues: (data.issues || []).filter((issue) => !generatedIssueIds.has(issue.id)),
    notifications: (data.notifications || []).filter(
      (notification) => !generatedNotificationIds.has(notification.id)
    ),
  };
}

function createId(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function formatShortDate(value) {
  return new Date(value).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function formatRelativeTime(value) {
  const diffMs = Date.now() - new Date(value).getTime();
  const hours = Math.max(1, Math.floor(diffMs / (1000 * 60 * 60)));
  if (hours < 24) {
    return `${hours}h ago`;
  }

  return `${Math.floor(hours / 24)}d ago`;
}

function titleCaseStatus(status) {
  if (status === 'in_progress') {
    return 'In Progress';
  }

  return status.charAt(0).toUpperCase() + status.slice(1);
}

function normalizeCredential(value) {
  return String(value || '').trim().toLowerCase();
}

function normalizeCategory(category) {
  const map = {
    Road: 'Potholes',
    Electricity: 'Street Light',
    Sanitation: 'Waste',
    Water: 'Water Leak',
    'Public Safety': 'Graffiti',
    Other: 'Graffiti',
  };

  return map[category] || category;
}

function getDistanceKm(a, b) {
  if (!a || !b) {
    return 0;
  }

  const toRad = (value) => (value * Math.PI) / 180;
  const earthRadius = 6371;
  const dLat = toRad(b.latitude - a.latitude);
  const dLon = toRad(b.longitude - a.longitude);
  const lat1 = toRad(a.latitude);
  const lat2 = toRad(b.latitude);
  const haversine =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;

  return 2 * earthRadius * Math.asin(Math.sqrt(haversine));
}

function getPrimaryMedia(issue) {
  if (issue.reportMedia?.length) {
    return issue.reportMedia[0].uri;
  }

  return fallbackMediaByCategory[issue.category] || fallbackMediaByCategory.Other;
}

function createNotification(userId, issueId, title, message) {
  return {
    id: createId('note'),
    userId,
    issueId,
    title,
    message,
    read: false,
    createdAt: new Date().toISOString(),
  };
}

function finalizeIssues(data) {
  const now = Date.now();
  let changed = false;
  const notifications = [...data.notifications];

  const issues = data.issues.map((issue) => {
    const shouldComplete =
      issue.status === 'resolved' &&
      issue.reporterConfirmed &&
      issue.validationEndsAt &&
      new Date(issue.validationEndsAt).getTime() <= now &&
      (issue.reactions?.dislikeBy?.length || 0) === 0;

    if (!shouldComplete) {
      return issue;
    }

    changed = true;
    notifications.unshift(
      createNotification(
        issue.reporterId,
        issue.id,
        'Issue Completed',
        `${issue.title} passed the 7-day validation and is now completed.`
      )
    );

    return {
      ...issue,
      status: 'completed',
      updatedAt: new Date().toISOString(),
    };
  });

  return changed ? { ...data, issues, notifications } : data;
}

async function loadDatabase() {
  const raw = await AsyncStorage.getItem(STORAGE_KEY);
  const parsed = raw ? removeGeneratedData(mergeUsersFromSeed(JSON.parse(raw))) : cloneSeed();
  const finalized = finalizeIssues(parsed);
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(finalized));
  return finalized;
}

async function saveDatabase(data) {
  const finalized = finalizeIssues(data);
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(finalized));
  return finalized;
}

export default function App() {
  const [db, setDb] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loggedIn, setLoggedIn] = useState(false);
  const [selectedRole, setSelectedRole] = useState('user');
  const [currentUserId, setCurrentUserId] = useState(null);
  const [activeTab, setActiveTab] = useState('home');
  const [selectedIssueId, setSelectedIssueId] = useState(null);
  const [navigationHistory, setNavigationHistory] = useState([]);
  const [currentLocation, setCurrentLocation] = useState(null);
  const [authForm, setAuthForm] = useState({
    identifier: 'ananya_civic',
    password: 'Ananya@123',
  });
  const [reportForm, setReportForm] = useState({
    category: 'Road Damage',
    description: '',
    media: [],
  });
  const [reportMode, setReportMode] = useState('form');

  useEffect(() => {
    initialize();
  }, []);

  useEffect(() => {
    if (selectedRole === 'admin') {
      setAuthForm({
        identifier: 'city_admin',
        password: 'Admin@123',
      });
      return;
    }

    setAuthForm({
      identifier: 'ananya_civic',
      password: 'Ananya@123',
    });
  }, [selectedRole]);

  const currentUser = useMemo(() => {
    if (!db) {
      return null;
    }

    if (currentUserId) {
      return db.users.find((user) => user.id === currentUserId) || null;
    }

    return db.users.find((user) => user.role === selectedRole) || db.users[0];
  }, [db, selectedRole, currentUserId]);

  const selectedIssue = useMemo(() => {
    if (!db || !selectedIssueId) {
      return null;
    }

    return db.issues.find((issue) => issue.id === selectedIssueId) || null;
  }, [db, selectedIssueId]);

  const sortedIssues = useMemo(() => {
    if (!db) {
      return [];
    }

    const order = ['open', 'in_progress', 'resolved', 'completed'];
    return [...db.issues].sort((left, right) => {
      const byStatus = order.indexOf(left.status) - order.indexOf(right.status);
      if (byStatus !== 0) {
        return byStatus;
      }

      return new Date(right.updatedAt) - new Date(left.updatedAt);
    });
  }, [db]);

  const stats = useMemo(() => {
    if (!db || !currentUser) {
      return null;
    }

    const userReports = db.issues.filter((issue) => issue.reporterId === currentUser.id);
    const resolvedCount = db.issues.filter((issue) => issue.status === 'resolved' || issue.status === 'completed').length;
    const upvotes = db.issues.reduce((count, issue) => count + (issue.reactions?.likeBy?.length || 0), 0);
    const downvotes = db.issues.reduce((count, issue) => count + (issue.reactions?.dislikeBy?.length || 0), 0);
    const completionRate = db.issues.length
      ? Math.round((db.issues.filter((issue) => issue.status === 'completed').length / db.issues.length) * 100)
      : 0;

    return {
      reportsLast7Days: db.issues.filter((issue) => Date.now() - new Date(issue.createdAt).getTime() < 7 * 24 * 60 * 60 * 1000).length,
      resolvedLast7Days: db.issues.filter((issue) => issue.resolvedAt && Date.now() - new Date(issue.resolvedAt).getTime() < 7 * 24 * 60 * 60 * 1000).length,
      myReports: userReports.length,
      myResolved: userReports.filter((issue) => issue.status === 'resolved' || issue.status === 'completed').length,
      totalResolved: resolvedCount,
      upvotes,
      downvotes,
      completionRate,
    };
  }, [db, currentUser]);

  const userNotifications = useMemo(() => {
    if (!db || !currentUser) {
      return [];
    }

    return db.notifications
      .filter((item) => item.userId === currentUser.id)
      .sort((left, right) => new Date(right.createdAt) - new Date(left.createdAt));
  }, [db, currentUser]);

  async function initialize() {
    try {
      setLoading(true);
      const data = await loadDatabase();
      setDb(data);
    } catch (error) {
      Alert.alert('Startup error', error.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (currentUser?.role === 'user') {
      refreshLocation(currentUser);
    } else {
      setCurrentLocation(null);
    }
  }, [currentUser?.id]);

  async function refreshLocation(user = currentUser) {
    if (!user || user.role !== 'user') {
      return;
    }

    const permission = await Location.requestForegroundPermissionsAsync();
    if (permission.status !== 'granted') {
      setCurrentLocation(user.homeLocation || null);
      return;
    }

    try {
      const position = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
      });

      setCurrentLocation({
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
      });
    } catch {
      setCurrentLocation(user.homeLocation || null);
    }
  }

  async function persist(updater) {
    const next = updater(db);
    const saved = await saveDatabase(next);
    setDb(saved);
  }

  function navigateToTab(nextTab) {
    setNavigationHistory((prev) => {
      if (selectedIssueId) {
        return [...prev, { type: 'issue', issueId: selectedIssueId, tab: activeTab }];
      }

      if (activeTab === nextTab) {
        return prev;
      }

      return [...prev, { type: 'tab', tab: activeTab }];
    });
    setSelectedIssueId(null);
    setActiveTab(nextTab);
  }

  function openIssue(issueId) {
    setNavigationHistory((prev) => [...prev, { type: 'tab', tab: activeTab }]);
    setSelectedIssueId(issueId);
  }

  function goBack() {
    if (selectedIssueId) {
      setSelectedIssueId(null);

      if (navigationHistory.length > 0) {
        const previous = navigationHistory[navigationHistory.length - 1];
        setNavigationHistory((prev) => prev.slice(0, -1));
        if (previous.tab) {
          setActiveTab(previous.tab);
        }
      }
      return;
    }

    if (navigationHistory.length === 0) {
      if (activeTab !== 'home') {
        setActiveTab('home');
      }
      return;
    }

    const previous = navigationHistory[navigationHistory.length - 1];
    setNavigationHistory((prev) => prev.slice(0, -1));

    if (previous.type === 'issue' && previous.issueId) {
      setActiveTab(previous.tab || 'home');
      setSelectedIssueId(previous.issueId);
      return;
    }

    setSelectedIssueId(null);
    setActiveTab(previous.tab || 'home');
  }

  useEffect(() => {
    if (Platform.OS !== 'android' || !loggedIn) {
      return undefined;
    }

    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      const canGoBack = Boolean(selectedIssueId) || activeTab !== 'home' || navigationHistory.length > 0;

      if (!canGoBack) {
        return false;
      }

      goBack();
      return true;
    });

    return () => subscription.remove();
  }, [loggedIn, selectedIssueId, activeTab, navigationHistory]);

  async function pickReportMedia() {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      Alert.alert('Permission needed', 'Allow gallery access to attach issue evidence.');
      return;
    }

    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.All,
      quality: 0.7,
    });

    if (result.canceled) {
      return;
    }

    const asset = result.assets[0];
    setReportForm((prev) => ({
      ...prev,
      media: [
        ...prev.media,
        {
          id: createId('media'),
          uri: asset.uri,
          type: asset.type === 'video' ? 'video' : 'image',
          fileName: asset.fileName || asset.uri.split('/').pop(),
        },
      ],
    }));
  }

  async function submitReport() {
    if (!currentUser) {
      return;
    }

    if (!reportForm.description.trim()) {
      Alert.alert('Missing description', 'Please describe the issue before submitting.');
      return;
    }

    const sourceLocation = currentLocation || currentUser.homeLocation;
    if (!sourceLocation) {
      Alert.alert('Location missing', 'Please enable location before submitting the report.');
      return;
    }

    const now = new Date().toISOString();
    const categoryMap = {
      Potholes: 'Road',
      'Road Damage': 'Road',
      Waste: 'Sanitation',
      'Street Light': 'Electricity',
      'Water Leak': 'Water',
      Graffiti: 'Other',
    };

    const newIssue = {
      id: createId('issue'),
      title: `${reportForm.category} Report`,
      description: reportForm.description.trim(),
      category: categoryMap[reportForm.category] || 'Other',
      status: 'open',
      reporterId: currentUser.id,
      createdAt: now,
      updatedAt: now,
      location: {
        latitude: sourceLocation.latitude,
        longitude: sourceLocation.longitude,
        address: `Lat ${sourceLocation.latitude.toFixed(4)}, Lng ${sourceLocation.longitude.toFixed(4)}`,
      },
      reportMedia:
        reportForm.media.length > 0
          ? reportForm.media
          : [
              {
                id: createId('media'),
                uri: fallbackMediaByCategory[categoryMap[reportForm.category] || 'Other'],
                type: 'image',
              },
            ],
      resolutionMedia: [],
      adminNotes: '',
      resolvedAt: null,
      validationEndsAt: null,
      reporterConfirmed: false,
      reactions: {
        likeBy: [],
        dislikeBy: [],
      },
    };

    await persist((data) => ({
      ...data,
      issues: [newIssue, ...data.issues],
      notifications: [
        createNotification(
          currentUser.id,
          newIssue.id,
          'Report Submitted',
          'Your issue was submitted successfully and is waiting for admin review.'
        ),
        ...data.notifications,
      ],
    }));

    setReportForm({
      category: 'Road Damage',
      description: '',
      media: [],
    });
    setNavigationHistory((prev) => [...prev, { type: 'tab', tab: 'add' }, { type: 'tab', tab: 'reports' }]);
    setActiveTab('reports');
    setSelectedIssueId(newIssue.id);
  }

  async function updateIssue(issueId, updater) {
    await persist((data) => ({
      ...data,
      issues: data.issues.map((issue) =>
        issue.id === issueId
          ? {
              ...issue,
              ...updater(issue),
              updatedAt: new Date().toISOString(),
            }
          : issue
      ),
    }));
  }

  async function confirmResolved(issue) {
    await updateIssue(issue.id, () => ({
      reporterConfirmed: true,
    }));
    await persist((data) => ({
      ...data,
      notifications: [
        createNotification(
          issue.reporterId,
          issue.id,
          'Confirmation Saved',
          'Your confirmation has been saved. The issue will complete after the 7-day review period if there are no dislikes.'
        ),
        ...data.notifications,
      ],
    }));
  }

  async function reactToResolved(issue, type) {
    if (!currentUser) {
      return;
    }

    if (type === 'dislike') {
      await persist((data) => ({
        ...data,
        issues: data.issues.map((item) =>
          item.id === issue.id
            ? {
                ...item,
                status: 'open',
                resolutionMedia: [],
                resolvedAt: null,
                validationEndsAt: null,
                reporterConfirmed: false,
                updatedAt: new Date().toISOString(),
                reactions: {
                  likeBy: [],
                  dislikeBy: [],
                },
              }
            : item
        ),
        notifications: [
          createNotification(
            issue.reporterId,
            issue.id,
            'Issue Reopened',
            'A community member marked the issue as unresolved, so it returned to the admin queue.'
          ),
          ...data.notifications,
        ],
      }));
      return;
    }

    await updateIssue(issue.id, (item) => ({
      reactions: {
        likeBy: Array.from(new Set([...(item.reactions?.likeBy || []), currentUser.id])),
        dislikeBy: item.reactions?.dislikeBy || [],
      },
    }));
  }

  async function markAllRead() {
    if (!currentUser) {
      return;
    }

    await persist((data) => ({
      ...data,
      notifications: data.notifications.map((item) =>
        item.userId === currentUser.id
          ? {
              ...item,
              read: true,
            }
          : item
      ),
    }));
  }

  async function adminMove(issue, nextStatus) {
    if (nextStatus === 'resolved') {
      await updateIssue(issue.id, () => ({
        status: 'resolved',
        resolvedAt: new Date().toISOString(),
        validationEndsAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
        resolutionMedia: [
          {
            id: createId('resolved-media'),
            uri: 'https://images.unsplash.com/photo-1528740561666-dc2479dc08ab?auto=format&fit=crop&w=1200&q=80',
            type: 'image',
          },
        ],
      }));
      await persist((data) => ({
        ...data,
        notifications: [
          createNotification(
            issue.reporterId,
            issue.id,
            'Issue Resolved',
            'The admin marked your issue as resolved and uploaded the resolved-site photo.'
          ),
          ...data.notifications,
        ],
      }));
      return;
    }

    await updateIssue(issue.id, () => ({
      status: nextStatus,
    }));
  }

  function handleLogin() {
    if (!db) {
      return;
    }

    const identifier = normalizeCredential(authForm.identifier);
    const password = authForm.password.trim();

    if (!identifier || !password) {
      Alert.alert('Missing details', 'Enter your username or email and password.');
      return;
    }

    const matchedUser = db.users.find((user) => {
      const userNameMatch = normalizeCredential(user.username) === identifier;
      const emailMatch = normalizeCredential(user.email) === identifier;
      const nameMatch = normalizeCredential(user.name) === identifier;
      return (userNameMatch || emailMatch || nameMatch) && user.password === password;
    });

    if (!matchedUser) {
      Alert.alert(
        'Login failed',
        'Use a valid demo username, email, or name with the correct password.'
      );
      return;
    }

    setSelectedRole(matchedUser.role);
    setCurrentUserId(matchedUser.id);
    setLoggedIn(true);
    setNavigationHistory([]);
    setActiveTab('home');
    setSelectedIssueId(null);
  }

  if (loading || !db || !stats || !currentUser) {
    return (
      <SafeAreaView style={styles.loadingPage}>
        <StatusBar style="dark" />
        <ActivityIndicator size="large" color="#2f6b2f" />
        <Text style={styles.loadingText}>Loading Civic Connect...</Text>
      </SafeAreaView>
    );
  }

  if (!loggedIn) {
    return (
      <SafeAreaView style={styles.authPage}>
        <StatusBar style="dark" />
        <ScrollView contentContainerStyle={styles.authScroll}>
          <View style={styles.authCard}>
            <Pressable
              style={styles.backButton}
              onPress={() => {
                setSelectedRole('user');
                setAuthForm({
                  identifier: 'ananya_civic',
                  password: 'Ananya@123',
                });
              }}
            >
              <Ionicons name="arrow-back" size={20} color="#1d2736" />
            </Pressable>
            <Text style={styles.authTopLabel}>Login</Text>
            <Text style={styles.authTitle}>Welcome Back</Text>
            <Text style={styles.authSubtitle}>Enter your civic credentials to continue</Text>

            <InputField
              label="Username or Email"
              value={authForm.identifier}
              onChangeText={(text) => setAuthForm((prev) => ({ ...prev, identifier: text }))}
              placeholder={selectedRole === 'admin' ? 'city_admin' : 'ananya_civic'}
            />
            <InputField
              label="Password"
              value={authForm.password}
              onChangeText={(text) => setAuthForm((prev) => ({ ...prev, password: text }))}
              placeholder="Enter secure password"
              secure
            />

            <View style={styles.roleToggle}>
              <RoleChip active={selectedRole === 'user'} label="Citizen" onPress={() => setSelectedRole('user')} />
              <RoleChip active={selectedRole === 'admin'} label="Admin" onPress={() => setSelectedRole('admin')} />
            </View>

            <Pressable style={styles.loginButton} onPress={handleLogin}>
              <Text style={styles.loginButtonText}>Login to Account</Text>
              <MaterialIcons name="login" size={18} color="#fff" />
            </Pressable>

            <View style={styles.demoCredentialBox}>
              <Text style={styles.demoCredentialTitle}>Demo Credentials</Text>
              <Text style={styles.demoCredentialText}>
                Citizen: `ananya_civic` / `Ananya@123`
              </Text>
              <Text style={styles.demoCredentialText}>Citizen: `rahul_civic` / `Rahul@123`</Text>
              <Text style={styles.demoCredentialText}>Citizen: `meera_civic` / `Meera@123`</Text>
              <Text style={styles.demoCredentialText}>Admin: `city_admin` / `Admin@123`</Text>
            </View>

            <Text style={styles.authHelpText}>Role selection is optional now. Correct credentials will pick the right account automatically.</Text>
            <View style={styles.authDivider}>
              <View style={styles.dividerLine} />
              <Text style={styles.dividerText}>OR</Text>
              <View style={styles.dividerLine} />
            </View>
            <Text style={styles.authHelpText}>Don't have a civic ID? Register Now</Text>
            <Text style={styles.versionText}>CIVIC CORE PORTAL V4.2</Text>
          </View>
        </ScrollView>
      </SafeAreaView>
    );
  }

  if (selectedIssue) {
    return (
      <SafeAreaView style={styles.page}>
        <StatusBar style="dark" />
        <ScrollView contentContainerStyle={styles.screenContent}>
          <HeaderBar title="Report Location" onBack={goBack} />
          <MapCard issue={selectedIssue} currentLocation={currentLocation} />
          <DetailCard
            issue={selectedIssue}
            currentUser={currentUser}
            onConfirm={() => confirmResolved(selectedIssue)}
            onLike={() => reactToResolved(selectedIssue, 'like')}
            onDislike={() => reactToResolved(selectedIssue, 'dislike')}
          />
        </ScrollView>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.page}>
      <StatusBar style="dark" />
      <ScrollView contentContainerStyle={styles.screenContent}>
        {activeTab === 'home' ? (
          <HomeScreen
            currentUser={currentUser}
            stats={stats}
            issues={sortedIssues}
            onOpenIssue={openIssue}
            onOpenReports={() => navigateToTab('reports')}
            onOpenAlerts={() => navigateToTab('alerts')}
          />
        ) : null}

        {activeTab === 'reports' ? (
          <ReportsScreen issues={sortedIssues} onOpenIssue={openIssue} onBack={goBack} />
        ) : null}

        {activeTab === 'add' ? (
          <AddReportScreen
            reportForm={reportForm}
            setReportForm={setReportForm}
            reportMode={reportMode}
            setReportMode={setReportMode}
            onCapture={pickReportMedia}
            onSubmit={submitReport}
            onViewReports={() => navigateToTab('reports')}
            nearbyIssues={sortedIssues.slice(0, 2)}
            onOpenIssue={openIssue}
            onBack={goBack}
          />
        ) : null}

        {activeTab === 'alerts' ? (
          <AlertsScreen notifications={userNotifications} onMarkAllRead={markAllRead} onBack={goBack} />
        ) : null}

        {activeTab === 'profile' ? (
          <ProfileScreen
            currentUser={currentUser}
            stats={stats}
            issues={sortedIssues}
            onRoleChange={(role) => {
              setSelectedRole(role);
              const nextUser = db.users.find((user) => user.role === role);
              if (nextUser) {
                setCurrentUserId(nextUser.id);
              }
            }}
            onLogout={() => {
              setLoggedIn(false);
              setCurrentUserId(null);
              setNavigationHistory([]);
              setActiveTab('home');
            }}
            onAdminMove={adminMove}
            onOpenIssue={openIssue}
            onBack={goBack}
          />
        ) : null}
      </ScrollView>

      <BottomNav activeTab={activeTab} onChange={navigateToTab} />
    </SafeAreaView>
  );
}

function HomeScreen({ currentUser, stats, issues, onOpenIssue, onOpenReports, onOpenAlerts }) {
  const districtSummary = issues.reduce((accumulator, issue) => {
    const parts = (issue.location?.address || 'Unknown Area').split(',');
    const districtName = parts[parts.length - 1].trim() || parts[0].trim() || 'Unknown Area';
    const current = accumulator[districtName] || {
      name: districtName,
      reports: 0,
      resolved: 0,
    };

    current.reports += 1;
    if (issue.status === 'resolved' || issue.status === 'completed') {
      current.resolved += 1;
    }

    accumulator[districtName] = current;
    return accumulator;
  }, {});

  const topDistricts = Object.values(districtSummary)
    .sort((left, right) => right.reports - left.reports)
    .slice(0, 3);

  return (
    <>
      <View style={styles.homeTopRow}>
        <View style={styles.brandRow}>
          <View style={styles.logoBadge}>
            <Ionicons name="leaf" size={18} color="#316c31" />
          </View>
          <Text style={styles.brandTitle}>Civic Connect</Text>
        </View>
        <Pressable style={styles.iconCircle} onPress={onOpenAlerts}>
          <Ionicons name="settings" size={20} color="#1d2736" />
        </Pressable>
      </View>

      <View style={styles.heroCard}>
        <Image source={{ uri: mapPreview }} style={styles.heroImage} />
        <View style={styles.heroOverlay} />
        <View style={styles.heroContent}>
          <Text style={styles.heroChip}>CURRENT DISTRICT</Text>
          <Text style={styles.heroTitle}>Green Valley District</Text>
          <Text style={styles.heroSubTitle}>Active Now</Text>
        </View>
      </View>

      <View style={styles.metricGrid}>
        <MetricCard
          title="LAST 7 DAYS"
          value={String(stats.reportsLast7Days)}
          label="Reports"
          subLabel={`${stats.resolvedLast7Days} Resolved`}
        />
        <MetricCard
          title="MY IMPACT"
          value={String(stats.myReports)}
          label="Contributions"
          subLabel={`${stats.myResolved} Resolved`}
        />
        <MetricCard
          icon={<MaterialIcons name="description" size={18} color="#8a96a8" />}
          value={String(stats.myReports)}
          label="Your Reports"
        />
        <MetricCard
          icon={<MaterialCommunityIcons name="check-decagram-outline" size={18} color="#8da48d" />}
          value={String(stats.totalResolved)}
          label="Resolved in District"
          tint="#eef4ee"
        />
        <MetricCard
          icon={<Ionicons name="thumbs-up" size={18} color="#568d56" />}
          value={String(stats.upvotes)}
          label="Your Upvotes"
          tint="#ebf1eb"
        />
        <MetricCard
          icon={<Ionicons name="thumbs-down" size={18} color="#b28b74" />}
          value={String(stats.downvotes)}
          label="Your Downvotes"
          tint="#f6efea"
        />
      </View>

      <View style={styles.goalCard}>
        <View style={{ flex: 1 }}>
          <Text style={styles.sectionHeading}>Community Goal</Text>
          <Text style={styles.goalLabel}>District Resolution Rate</Text>
          <Text style={styles.goalTarget}>TARGET 90%</Text>
        </View>
        <ProgressRing percentage={Math.max(stats.completionRate, 5)} />
      </View>

      <View style={styles.sectionHeaderRow}>
        <Text style={styles.sectionHeading}>Top Areas</Text>
        <Text style={styles.sectionLink}>Live Data</Text>
      </View>

      {topDistricts.length > 0 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <View style={styles.horizontalRow}>
            {topDistricts.map((district, index) => {
              const resolvedPercent = district.reports
                ? Math.round((district.resolved / district.reports) * 100)
                : 0;

              return (
                <View key={district.name} style={styles.districtCard}>
                  <View style={styles.districtTopRow}>
                    <Text style={styles.districtRank}>#{index + 1}</Text>
                    <Text style={styles.districtName}>{district.name}</Text>
                    <Text style={styles.districtBadge}>{resolvedPercent}% Res.</Text>
                  </View>
                  <Text style={styles.districtReports}>Total Reports</Text>
                  <Text style={styles.districtCount}>{district.reports.toLocaleString()}</Text>
                  <View style={styles.progressBarTrack}>
                    <View style={[styles.progressBarFill, { width: `${resolvedPercent}%` }]} />
                  </View>
                </View>
              );
            })}
          </View>
        </ScrollView>
      ) : (
        <View style={styles.profileStrip}>
          <Text style={styles.profileStripTitle}>No area data yet</Text>
          <Text style={styles.profileStripSub}>Submit the first issue report to build live district summaries.</Text>
        </View>
      )}

      <View style={styles.sectionHeaderRow}>
        <Text style={styles.sectionHeading}>Featured Reports</Text>
        <Pressable onPress={onOpenReports}>
          <Text style={styles.sectionLink}>View All</Text>
        </Pressable>
      </View>

      {issues.length > 0 ? (
        issues.slice(0, 2).map((issue) => (
          <FeaturedIssueCard key={issue.id} issue={issue} onPress={() => onOpenIssue(issue.id)} />
        ))
      ) : (
        <View style={styles.profileStrip}>
          <Text style={styles.profileStripTitle}>No reports yet</Text>
          <Text style={styles.profileStripSub}>Use the add report page to create the first issue.</Text>
        </View>
      )}

      <View style={styles.profileStrip}>
        <Text style={styles.profileStripTitle}>Logged in as {currentUser.name}</Text>
        <Text style={styles.profileStripSub}>Role: {currentUser.role === 'admin' ? 'Administrator' : 'Citizen Reporter'}</Text>
      </View>
    </>
  );
}

function ReportsScreen({ issues, onOpenIssue, onBack }) {
  const [filter, setFilter] = useState('All');
  const filters = ['All', 'Potholes', 'Waste', 'Water', 'Graffiti'];

  const filteredIssues =
    filter === 'All'
      ? issues
      : issues.filter((issue) => normalizeCategory(issue.category) === filter);

  return (
    <>
      <HeaderBar title="Community Reports" onBack={onBack} />
      <View style={styles.searchBar}>
        <Feather name="search" size={18} color="#96a1b1" />
        <Text style={styles.searchPlaceholder}>Search reports by keyword...</Text>
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <View style={styles.filterRow}>
          {filters.map((item) => (
            <Pressable
              key={item}
              onPress={() => setFilter(item)}
              style={[styles.filterChip, filter === item && styles.filterChipActive]}
            >
              <Text style={[styles.filterChipText, filter === item && styles.filterChipTextActive]}>{item}</Text>
            </Pressable>
          ))}
        </View>
      </ScrollView>

      {filteredIssues.length > 0 ? (
        filteredIssues.map((issue) => (
          <CommunityCard key={issue.id} issue={issue} onPress={() => onOpenIssue(issue.id)} />
        ))
      ) : (
        <View style={styles.profileStrip}>
          <Text style={styles.profileStripTitle}>No matching reports</Text>
          <Text style={styles.profileStripSub}>Try another filter or create a new report.</Text>
        </View>
      )}
    </>
  );
}

function AddReportScreen({
  reportForm,
  setReportForm,
  reportMode,
  setReportMode,
  onCapture,
  onSubmit,
  onViewReports,
  nearbyIssues,
  onOpenIssue,
  onBack,
}) {
  return (
    <>
      <HeaderBar title="Add Report" onBack={onBack} />
      <View style={styles.addIntroCard}>
        <View style={styles.issueIconWrap}>
          <Ionicons name="add" size={18} color="#2f6b2f" />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={styles.introTitle}>Submit Issue</Text>
          <Text style={styles.introText}>Improve your neighborhood</Text>
        </View>
        <Pressable
          style={[styles.modeButton, reportMode === 'form' && styles.modeButtonActive]}
          onPress={() => setReportMode(reportMode === 'form' ? 'preview' : 'form')}
        >
          <Text style={[styles.modeButtonText, reportMode === 'form' && styles.modeButtonTextActive]}>
            {reportMode === 'form' ? 'Open Form' : 'Preview'}
          </Text>
        </Pressable>
      </View>

      <View style={styles.formCard}>
        <Text style={styles.sectionHeading}>Report Details</Text>
        <Text style={styles.fieldLabel}>Report Type</Text>
        <View style={styles.selectorRow}>
          <Text style={styles.selectorText}>{reportForm.category}</Text>
          <Feather name="chevron-down" size={18} color="#7e8795" />
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <View style={styles.filterRow}>
            {reportCategories.map((category) => (
              <Pressable
                key={category}
                onPress={() => setReportForm((prev) => ({ ...prev, category }))}
                style={[
                  styles.formCategoryChip,
                  reportForm.category === category && styles.formCategoryChipActive,
                ]}
              >
                <Text
                  style={[
                    styles.formCategoryChipText,
                    reportForm.category === category && styles.formCategoryChipTextActive,
                  ]}
                >
                  {category}
                </Text>
              </Pressable>
            ))}
          </View>
        </ScrollView>

        <Text style={styles.fieldLabel}>Description</Text>
        <TextInput
          multiline
          value={reportForm.description}
          onChangeText={(text) => setReportForm((prev) => ({ ...prev, description: text }))}
          placeholder="Describe the issue (max 100 words)..."
          placeholderTextColor="#9aa4b2"
          style={styles.reportInput}
        />

        <Pressable style={styles.captureButton} onPress={onCapture}>
          <MaterialIcons name="photo-camera" size={18} color="#2f6b2f" />
          <Text style={styles.captureButtonText}>Capture Image</Text>
        </Pressable>

        {reportForm.media.length > 0 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            <View style={styles.horizontalRow}>
              {reportForm.media.map((item) => (
                <Image key={item.id} source={{ uri: item.uri }} style={styles.capturedPreview} />
              ))}
            </View>
          </ScrollView>
        ) : null}

        <Pressable style={styles.submitButton} onPress={onSubmit}>
          <Text style={styles.submitButtonText}>Submit Report</Text>
        </Pressable>
      </View>

      <View style={styles.nearbyPromptCard}>
        <View style={{ flex: 1 }}>
          <Text style={styles.nearbyPromptTitle}>Would you like to see reports near you?</Text>
          <Text style={styles.nearbyPromptText}>Discover active issues in your radius</Text>
        </View>
        <Pressable style={styles.smallPillButton} onPress={onViewReports}>
          <Text style={styles.smallPillText}>View Reports</Text>
        </Pressable>
      </View>

      <Text style={styles.sectionHeading}>Recent reports</Text>
      {nearbyIssues.length > 0 ? (
        nearbyIssues.map((issue) => (
          <NearbyIssueRow key={issue.id} issue={issue} onPress={() => onOpenIssue(issue.id)} />
        ))
      ) : (
        <View style={styles.profileStrip}>
          <Text style={styles.profileStripTitle}>No saved reports yet</Text>
          <Text style={styles.profileStripSub}>Submitted issues will appear here immediately.</Text>
        </View>
      )}
    </>
  );
}

function AlertsScreen({ notifications, onMarkAllRead, onBack }) {
  return (
    <>
      <HeaderBar title="Notifications" onBack={onBack} />
      <View style={styles.sectionHeaderRow}>
        <Text style={styles.notificationsTitle}>Notifications</Text>
        <Pressable onPress={onMarkAllRead}>
          <Text style={styles.sectionLink}>Mark all as read</Text>
        </Pressable>
      </View>
      <Text style={styles.notificationSubText}>{notifications.filter((item) => !item.read).length} New Alerts Today</Text>

      <View style={styles.filterTabs}>
        {['All', 'Unread', 'Reports', 'Updates'].map((item, index) => (
          <View key={item} style={[styles.alertTab, index === 0 && styles.alertTabActive]}>
            <Text style={[styles.alertTabText, index === 0 && styles.alertTabTextActive]}>{item}</Text>
          </View>
        ))}
      </View>

      {notifications.length > 0 ? (
        notifications.map((item) => (
          <NotificationCard key={item.id} notification={item} />
        ))
      ) : (
        <View style={styles.profileStrip}>
          <Text style={styles.profileStripTitle}>No notifications</Text>
          <Text style={styles.profileStripSub}>New issue updates will appear here.</Text>
        </View>
      )}

      <Text style={styles.sectionHeading}>Latest Update</Text>
      <View style={styles.recentAreaCard}>
        <Image source={{ uri: mapPreview }} style={styles.recentAreaImage} />
        <View style={styles.recentAreaOverlay} />
        <View style={styles.recentAreaContent}>
          <Text style={styles.recentAreaTitle}>
            {notifications[0]?.title || 'Community Alerts'}
          </Text>
          <Text style={styles.recentAreaText}>
            {notifications[0]?.message || 'Your newest civic activity will be shown here.'}
          </Text>
        </View>
      </View>
    </>
  );
}

function ProfileScreen({ currentUser, stats, issues, onRoleChange, onLogout, onAdminMove, onOpenIssue, onBack }) {
  const adminQueue = issues.filter((issue) => issue.status !== 'completed');

  return (
    <>
      <HeaderBar title={currentUser.role === 'admin' ? 'Admin Console' : 'Profile'} onBack={onBack} />
      <View style={styles.profileHeroCard}>
        <View style={styles.profileAvatar}>
          <Text style={styles.profileAvatarText}>{currentUser.name.charAt(0)}</Text>
        </View>
        <View style={{ flex: 1 }}>
          <Text style={styles.profileName}>{currentUser.name}</Text>
          <Text style={styles.profileRole}>
            {currentUser.role === 'admin' ? 'District Operations Admin' : 'Citizen Reporter'}
          </Text>
          <Text style={styles.profileRole}>Contribution Score: {stats.upvotes + stats.myReports}</Text>
        </View>
      </View>

      <View style={styles.roleToggle}>
        <RoleChip active={currentUser.role === 'user'} label="Citizen View" onPress={() => onRoleChange('user')} />
        <RoleChip active={currentUser.role === 'admin'} label="Admin View" onPress={() => onRoleChange('admin')} />
      </View>

      {currentUser.role === 'admin' ? (
        <View style={styles.formCard}>
          <Text style={styles.sectionHeading}>Admin Queue</Text>
          {adminQueue.map((issue) => (
            <View key={issue.id} style={styles.adminQueueCard}>
              <View style={styles.sectionHeaderRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.adminIssueTitle}>{issue.title}</Text>
                  <Text style={styles.adminIssueMeta}>{titleCaseStatus(issue.status)} • {issue.location.address}</Text>
                </View>
                <Pressable onPress={() => onOpenIssue(issue.id)}>
                  <Text style={styles.sectionLink}>Open</Text>
                </Pressable>
              </View>
              <View style={styles.filterRow}>
                {issue.status === 'open' ? (
                  <ActionPill label="Move to In Progress" onPress={() => onAdminMove(issue, 'in_progress')} />
                ) : null}
                {issue.status === 'in_progress' ? (
                  <ActionPill label="Mark Resolved" onPress={() => onAdminMove(issue, 'resolved')} />
                ) : null}
                {issue.status === 'resolved' ? (
                  <View style={styles.pendingBadge}>
                    <Text style={styles.pendingBadgeText}>Waiting for reporter and 7-day validation</Text>
                  </View>
                ) : null}
              </View>
            </View>
          ))}
        </View>
      ) : (
        <View style={styles.formCard}>
          <Text style={styles.sectionHeading}>My Activity Snapshot</Text>
          <View style={styles.metricGrid}>
            <MetricCard value={String(stats.myReports)} label="Reports Created" />
            <MetricCard value={String(stats.myResolved)} label="Reports Resolved" tint="#eef4ee" />
          </View>
        </View>
      )}

      <Pressable style={styles.logoutButton} onPress={onLogout}>
        <Text style={styles.logoutButtonText}>Logout</Text>
      </Pressable>
    </>
  );
}

function HeaderBar({ title, onBack }) {
  return (
    <View style={styles.headerBar}>
      {onBack ? (
        <Pressable onPress={onBack} style={styles.iconCircle}>
          <Ionicons name="arrow-back" size={20} color="#1d2736" />
        </Pressable>
      ) : (
        <View style={styles.headerSpacer} />
      )}
      <Text style={styles.headerBarTitle}>{title}</Text>
      <View style={styles.iconCircle}>
        <MaterialCommunityIcons name="tune-variant" size={18} color="#627083" />
      </View>
    </View>
  );
}

function BottomNav({ activeTab, onChange }) {
  return (
    <View style={styles.bottomNavShell}>
      <View style={styles.bottomNav}>
        <NavItem
          icon="home"
          label="Home"
          active={activeTab === 'home'}
          onPress={() => onChange('home')}
        />
        <NavItem
          icon="search"
          label="Reports"
          active={activeTab === 'reports'}
          onPress={() => onChange('reports')}
        />
        <Pressable style={styles.centerFab} onPress={() => onChange('add')}>
          <Ionicons name="add" size={26} color="#fff" />
        </Pressable>
        <NavItem
          icon="notifications"
          label="Alerts"
          active={activeTab === 'alerts'}
          onPress={() => onChange('alerts')}
        />
        <NavItem
          icon="person"
          label="Profile"
          active={activeTab === 'profile'}
          onPress={() => onChange('profile')}
        />
      </View>
    </View>
  );
}

function NavItem({ icon, label, active, onPress }) {
  return (
    <Pressable onPress={onPress} style={styles.navItem}>
      <Ionicons name={icon} size={18} color={active ? '#5ba95b' : '#9aa4b2'} />
      <Text style={[styles.navText, active && styles.navTextActive]}>{label}</Text>
    </Pressable>
  );
}

function FeaturedIssueCard({ issue, onPress }) {
  return (
    <Pressable onPress={onPress} style={styles.featuredCard}>
      <Image source={{ uri: getPrimaryMedia(issue) }} style={styles.featuredImage} />
      <View style={styles.featuredOverlayTag}>
        <Text style={styles.featuredOverlayText}>{titleCaseStatus(issue.status).toUpperCase()}</Text>
      </View>
      <View style={styles.featuredContent}>
        <Text style={styles.featuredCategory}>{normalizeCategory(issue.category)}</Text>
        <Text style={styles.featuredTitle}>{issue.title}</Text>
        <View style={styles.featuredFooter}>
          <View style={styles.locationRow}>
            <Ionicons name="location" size={12} color="#8792a1" />
            <Text style={styles.locationText}>{issue.location.address}</Text>
          </View>
          <Text style={styles.sectionLink}>View Details</Text>
        </View>
      </View>
    </Pressable>
  );
}

function CommunityCard({ issue, onPress }) {
  const totalReactions =
    (issue.reactions?.likeBy?.length || 0) + (issue.reactions?.dislikeBy?.length || 0);

  return (
    <Pressable onPress={onPress} style={styles.communityCard}>
      <Image source={{ uri: getPrimaryMedia(issue) }} style={styles.communityImage} />
      <View style={styles.communityStatusPill}>
        <Text style={styles.communityStatusText}>{titleCaseStatus(issue.status).toUpperCase()}</Text>
      </View>
      <View style={styles.communityContent}>
        <Text style={styles.featuredCategory}>{normalizeCategory(issue.category)}</Text>
        <View style={styles.sectionHeaderRow}>
          <Text style={styles.communityTitle}>{issue.title}</Text>
          <Text style={styles.communityCount}>{totalReactions}</Text>
        </View>
        <View style={styles.locationRow}>
          <Ionicons name="location" size={12} color="#8792a1" />
          <Text style={styles.locationText}>{issue.location.address}</Text>
        </View>
        <View style={styles.communityFooter}>
          <Text style={styles.reportedDate}>Reported {formatShortDate(issue.createdAt)}</Text>
          <Text style={styles.sectionLink}>View Details</Text>
        </View>
      </View>
    </Pressable>
  );
}

function NearbyIssueRow({ issue, onPress }) {
  return (
    <View style={styles.nearbyIssueCard}>
      <Image source={{ uri: getPrimaryMedia(issue) }} style={styles.nearbyIssueImage} />
      <View style={{ flex: 1 }}>
        <Text style={styles.nearbyStatus}>{titleCaseStatus(issue.status).toUpperCase()}</Text>
        <Text style={styles.nearbyTitle}>{issue.title}</Text>
        <Text style={styles.nearbyMeta}>{issue.location.address}</Text>
        <View style={styles.reactionRow}>
          <Text style={styles.reactionText}>Likes {issue.reactions?.likeBy?.length || 0}</Text>
          <Text style={styles.reactionText}>Dislikes {issue.reactions?.dislikeBy?.length || 0}</Text>
        </View>
      </View>
      <Pressable onPress={onPress}>
        <Text style={styles.sectionLink}>View</Text>
      </Pressable>
    </View>
  );
}

function NotificationCard({ notification }) {
  return (
    <View style={[styles.notificationCard, !notification.read && styles.notificationCardUnread]}>
      <View style={styles.notificationIconWrap}>
        <Ionicons
          name={notification.read ? 'checkmark-circle-outline' : 'warning-outline'}
          size={20}
          color={notification.read ? '#9ea7b4' : '#3d7d3d'}
        />
      </View>
      <View style={{ flex: 1 }}>
        <View style={styles.sectionHeaderRow}>
          <Text style={styles.notificationTitle}>{notification.title}</Text>
          <Text style={styles.notificationTime}>{formatRelativeTime(notification.createdAt)}</Text>
        </View>
        <Text style={styles.notificationBody}>{notification.message}</Text>
        <View style={styles.locationRow}>
          <Ionicons name="calendar-outline" size={12} color="#7f8a9a" />
          <Text style={styles.locationText}>{formatShortDate(notification.createdAt)}</Text>
        </View>
      </View>
    </View>
  );
}

function MapCard({ issue, currentLocation }) {
  const distance = currentLocation
    ? getDistanceKm(currentLocation, issue.location).toFixed(1)
    : '1.2';

  return (
    <View style={styles.mapCard}>
      <Image source={{ uri: mapPreview }} style={styles.mapImage} />
      <View style={styles.mapPin}>
        <Ionicons name="location" size={26} color="#2f6b2f" />
      </View>
      <View style={styles.mapBubble}>
        <Text style={styles.mapBubbleText}>Pothole Reported</Text>
      </View>
      <View style={styles.mapFloatingButton}>
        <Ionicons name="locate" size={18} color="#627083" />
      </View>

      <View style={styles.distancePanel}>
        <Text style={styles.distanceText}>{distance} km away from you</Text>
        <Pressable style={styles.directionsButton}>
          <MaterialIcons name="assistant-navigation" size={16} color="#fff" />
          <Text style={styles.directionsText}>Get Directions</Text>
        </Pressable>
      </View>
    </View>
  );
}

function DetailCard({ issue, currentUser, onConfirm, onLike, onDislike }) {
  const totalLikes = issue.reactions?.likeBy?.length || 0;
  const totalDislikes = issue.reactions?.dislikeBy?.length || 0;

  return (
    <>
      <View style={styles.sectionHeaderRow}>
        <Text style={styles.sectionHeading}>Report Details</Text>
        <View style={styles.activeBadge}>
          <Text style={styles.activeBadgeText}>{titleCaseStatus(issue.status).toUpperCase()}</Text>
        </View>
      </View>

      <View style={styles.detailPanel}>
        <Text style={styles.detailLabel}>ISSUE TYPE</Text>
        <Text style={styles.detailTitle}>{issue.title}</Text>
        <Text style={styles.detailLabel}>DESCRIPTION</Text>
        <Text style={styles.detailDescription}>{issue.description}</Text>
      </View>

      <View style={styles.detailPanel}>
        <Text style={styles.detailLabel}>EVIDENCE PHOTO</Text>
        <Image source={{ uri: getPrimaryMedia(issue) }} style={styles.detailImage} />
      </View>

      <View style={styles.detailFooterRow}>
        <Text style={styles.reportedDate}>Reported {formatRelativeTime(issue.createdAt)}</Text>
        <Text style={styles.reportedDate}>
          {totalLikes} likes | {totalDislikes} dislikes
        </Text>
      </View>

      {currentUser.role === 'user' && issue.reporterId === currentUser.id && issue.status === 'resolved' && !issue.reporterConfirmed ? (
        <Pressable style={styles.submitButton} onPress={onConfirm}>
          <Text style={styles.submitButtonText}>Confirm Resolution</Text>
        </Pressable>
      ) : null}

      {currentUser.role === 'user' && issue.status === 'resolved' ? (
        <View style={styles.detailActions}>
          <ActionPill label="Like" onPress={onLike} />
          <ActionPill label="Dislike" onPress={onDislike} subtle />
        </View>
      ) : null}
    </>
  );
}

function MetricCard({ title, value, label, subLabel, icon, tint }) {
  return (
    <View style={[styles.metricCard, tint ? { backgroundColor: tint } : null]}>
      {title ? <Text style={styles.metricTitle}>{title}</Text> : icon}
      <Text style={styles.metricValue}>{value}</Text>
      <Text style={styles.metricLabel}>{label}</Text>
      {subLabel ? <Text style={styles.metricSubLabel}>{subLabel}</Text> : null}
    </View>
  );
}

function ProgressRing({ percentage }) {
  return (
    <View style={styles.ringOuter}>
      <View style={styles.ringInner}>
        <Text style={styles.ringText}>{percentage}%</Text>
      </View>
    </View>
  );
}

function InputField({ label, value, onChangeText, placeholder, secure }) {
  return (
    <View style={styles.inputGroup}>
      <Text style={styles.inputLabel}>{label}</Text>
      <View style={styles.inputWrap}>
        <TextInput
          value={value}
          onChangeText={onChangeText}
          placeholder={placeholder}
          secureTextEntry={secure}
          placeholderTextColor="#a0a8b6"
          style={styles.input}
        />
        {secure ? <Ionicons name="eye-outline" size={18} color="#98a2af" /> : null}
      </View>
    </View>
  );
}

function RoleChip({ active, label, onPress }) {
  return (
    <Pressable onPress={onPress} style={[styles.roleChip, active && styles.roleChipActive]}>
      <Text style={[styles.roleChipText, active && styles.roleChipTextActive]}>{label}</Text>
    </Pressable>
  );
}

function ActionPill({ label, onPress, subtle }) {
  return (
    <Pressable onPress={onPress} style={[styles.actionPill, subtle && styles.actionPillSubtle]}>
      <Text style={[styles.actionPillText, subtle && styles.actionPillTextSubtle]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: '#f5f6f2' },
  loadingPage: { flex: 1, backgroundColor: '#f5f6f2', alignItems: 'center', justifyContent: 'center' },
  loadingText: { marginTop: 14, color: '#2f3746', fontSize: 16, fontWeight: '600' },
  authPage: { flex: 1, backgroundColor: '#6a63ff' },
  authScroll: { padding: 8 },
  authCard: {
    backgroundColor: '#fbfbf7',
    borderRadius: 18,
    paddingHorizontal: 22,
    paddingTop: 20,
    paddingBottom: 24,
    minHeight: '100%',
    borderWidth: 1,
    borderColor: '#dde3df',
  },
  backButton: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: '#fff' },
  authTopLabel: { alignSelf: 'center', marginTop: -24, fontSize: 16, fontWeight: '700', color: '#1c2433' },
  authTitle: { marginTop: 26, fontSize: 24, fontWeight: '800', color: '#182132', textAlign: 'center' },
  authSubtitle: { marginTop: 8, textAlign: 'center', color: '#70798b', fontSize: 15, marginBottom: 18 },
  inputGroup: { marginBottom: 14 },
  inputLabel: { color: '#404a5a', fontWeight: '700', fontSize: 13, marginBottom: 8 },
  inputWrap: {
    backgroundColor: '#f1f4f1',
    borderWidth: 1,
    borderColor: '#e1e6e1',
    borderRadius: 12,
    minHeight: 46,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
  },
  input: { flex: 1, color: '#1f2937', fontSize: 15 },
  roleToggle: { flexDirection: 'row', gap: 10, marginVertical: 8 },
  roleChip: { flex: 1, borderRadius: 12, paddingVertical: 10, backgroundColor: '#eef2ed', alignItems: 'center' },
  roleChipActive: { backgroundColor: '#2f6b2f' },
  roleChipText: { color: '#486050', fontWeight: '700' },
  roleChipTextActive: { color: '#fff' },
  loginButton: {
    marginTop: 8,
    backgroundColor: '#356f2d',
    borderRadius: 12,
    minHeight: 54,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: 10,
    shadowColor: '#234d1d',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.14,
    shadowRadius: 18,
    elevation: 5,
  },
  loginButtonText: { color: '#fff', fontWeight: '800', fontSize: 16 },
  demoCredentialBox: {
    marginTop: 14,
    backgroundColor: '#eef3eb',
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  demoCredentialTitle: {
    color: '#355232',
    fontWeight: '800',
    fontSize: 12,
    letterSpacing: 1,
  },
  demoCredentialText: {
    color: '#244129',
    marginTop: 6,
    fontWeight: '700',
  },
  authHelpText: { textAlign: 'center', color: '#6c7685', marginTop: 18, fontWeight: '600' },
  authDivider: { flexDirection: 'row', alignItems: 'center', marginTop: 20, gap: 12 },
  dividerLine: { flex: 1, height: 1, backgroundColor: '#e1e5e1' },
  dividerText: { color: '#9199a6', fontWeight: '700', fontSize: 12 },
  versionText: { marginTop: 8, textAlign: 'center', color: '#b4bcc8', fontSize: 11, letterSpacing: 1.3 },
  screenContent: { paddingHorizontal: 16, paddingTop: 10, paddingBottom: 120, gap: 14 },
  homeTopRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  logoBadge: { width: 32, height: 32, borderRadius: 16, backgroundColor: '#edf3ea', alignItems: 'center', justifyContent: 'center' },
  brandTitle: { fontSize: 24, fontWeight: '800', color: '#1d2432' },
  iconCircle: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  heroCard: { borderRadius: 22, overflow: 'hidden', height: 160, backgroundColor: '#253044' },
  heroImage: { width: '100%', height: '100%', position: 'absolute' },
  heroOverlay: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(22, 27, 39, 0.42)' },
  heroContent: { flex: 1, justifyContent: 'flex-end', padding: 16 },
  heroChip: {
    alignSelf: 'flex-start',
    color: '#fff',
    fontSize: 11,
    fontWeight: '800',
    backgroundColor: '#3f7f31',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    overflow: 'hidden',
  },
  heroTitle: { marginTop: 10, color: '#fff', fontSize: 31, fontWeight: '800' },
  heroSubTitle: { color: '#68b868', fontSize: 16, fontWeight: '700' },
  metricGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  metricCard: {
    width: '47.5%',
    backgroundColor: '#fbfaf8',
    borderRadius: 20,
    padding: 14,
    minHeight: 108,
    justifyContent: 'space-between',
    borderWidth: 1,
    borderColor: '#eaede8',
  },
  metricTitle: { fontSize: 11, letterSpacing: 1.4, fontWeight: '800', color: '#8f98a5' },
  metricValue: { fontSize: 33, fontWeight: '800', color: '#192230' },
  metricLabel: { color: '#778293', fontSize: 15 },
  metricSubLabel: { color: '#4f7b4f', fontWeight: '700', fontSize: 14 },
  goalCard: {
    backgroundColor: '#fffdfa',
    borderRadius: 22,
    borderWidth: 1,
    borderColor: '#eceee8',
    padding: 18,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
  },
  sectionHeading: { fontSize: 25, fontWeight: '800', color: '#1c2433' },
  goalLabel: { color: '#8a93a0', marginTop: 6 },
  goalTarget: { marginTop: 12, color: '#5f8d5f', fontWeight: '800' },
  ringOuter: {
    width: 92,
    height: 92,
    borderRadius: 46,
    borderWidth: 6,
    borderColor: '#356f2d',
    alignItems: 'center',
    justifyContent: 'center',
    borderRightColor: '#dbe5d9',
    borderTopColor: '#2f6b2f',
  },
  ringInner: { width: 66, height: 66, borderRadius: 33, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center' },
  ringText: { fontWeight: '800', fontSize: 24, color: '#243043' },
  sectionHeaderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 },
  sectionLink: { color: '#698d58', fontWeight: '800', fontSize: 13 },
  horizontalRow: { flexDirection: 'row', gap: 12 },
  districtCard: { width: 220, backgroundColor: '#fff', borderRadius: 20, borderWidth: 1, borderColor: '#eceee8', padding: 14 },
  districtTopRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  districtRank: { fontSize: 30, fontWeight: '800', color: '#356f2d' },
  districtName: { flex: 1, fontWeight: '800', color: '#273040' },
  districtBadge: { color: '#6b986a', backgroundColor: '#edf4eb', borderRadius: 10, paddingHorizontal: 8, paddingVertical: 4, fontSize: 11, fontWeight: '700' },
  districtReports: { color: '#96a0ad', marginTop: 10 },
  districtCount: { color: '#202838', fontSize: 20, fontWeight: '800', marginTop: 2 },
  progressBarTrack: { marginTop: 14, backgroundColor: '#edf1eb', height: 6, borderRadius: 4 },
  progressBarFill: { height: '100%', borderRadius: 4, backgroundColor: '#356f2d' },
  featuredCard: { backgroundColor: '#fff', borderRadius: 20, overflow: 'hidden', borderWidth: 1, borderColor: '#ecefe8' },
  featuredImage: { width: '100%', height: 180 },
  featuredOverlayTag: { position: 'absolute', top: 12, left: 12, backgroundColor: 'rgba(49, 92, 42, 0.95)', paddingHorizontal: 10, paddingVertical: 5, borderRadius: 9 },
  featuredOverlayText: { color: '#fff', fontSize: 11, fontWeight: '800' },
  featuredContent: { padding: 14, gap: 8 },
  featuredCategory: { color: '#627083', fontSize: 12, fontWeight: '800', letterSpacing: 1 },
  featuredTitle: { fontSize: 24, color: '#1d2433', fontWeight: '800' },
  featuredFooter: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 },
  locationRow: { flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 1 },
  locationText: { color: '#8a94a3', fontSize: 12, flexShrink: 1 },
  profileStrip: { backgroundColor: '#e9f0e6', borderRadius: 18, padding: 14 },
  profileStripTitle: { fontWeight: '800', color: '#243040', fontSize: 16 },
  profileStripSub: { color: '#6c7685', marginTop: 4 },
  headerBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  headerSpacer: { width: 32 },
  headerBarTitle: { fontSize: 24, fontWeight: '800', color: '#1d2433' },
  searchBar: { height: 48, borderRadius: 18, backgroundColor: '#fff', borderWidth: 1, borderColor: '#ecefe8', flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, gap: 10 },
  searchPlaceholder: { color: '#96a1b1' },
  filterRow: { flexDirection: 'row', gap: 8 },
  filterChip: { backgroundColor: '#fff', borderWidth: 1, borderColor: '#e8ece6', borderRadius: 14, paddingHorizontal: 14, paddingVertical: 9 },
  filterChipActive: { backgroundColor: '#356f2d', borderColor: '#356f2d' },
  filterChipText: { color: '#677284', fontWeight: '700' },
  filterChipTextActive: { color: '#fff' },
  communityCard: { backgroundColor: '#fff', borderRadius: 20, borderWidth: 1, borderColor: '#ecefe8', overflow: 'hidden' },
  communityImage: { width: '100%', height: 190 },
  communityStatusPill: { position: 'absolute', top: 12, left: 12, backgroundColor: '#416f2d', borderRadius: 10, paddingHorizontal: 10, paddingVertical: 6 },
  communityStatusText: { color: '#fff', fontWeight: '800', fontSize: 11 },
  communityContent: { padding: 14, gap: 8 },
  communityTitle: { flex: 1, color: '#1c2433', fontWeight: '800', fontSize: 22 },
  communityCount: { color: '#2d3443', fontSize: 20, fontWeight: '700' },
  communityFooter: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  reportedDate: { color: '#a1a9b6', fontSize: 12, fontWeight: '600' },
  addIntroCard: { backgroundColor: '#fff', borderRadius: 20, padding: 14, borderWidth: 1, borderColor: '#ecefe8', flexDirection: 'row', alignItems: 'center', gap: 12 },
  issueIconWrap: { width: 42, height: 42, borderRadius: 21, backgroundColor: '#eef3eb', alignItems: 'center', justifyContent: 'center' },
  introTitle: { color: '#202838', fontWeight: '800', fontSize: 20 },
  introText: { color: '#96a1b1', marginTop: 2 },
  modeButton: { backgroundColor: '#edf1ed', borderRadius: 14, paddingHorizontal: 16, paddingVertical: 12 },
  modeButtonActive: { backgroundColor: '#356f2d' },
  modeButtonText: { color: '#667284', fontWeight: '800' },
  modeButtonTextActive: { color: '#fff' },
  formCard: { backgroundColor: '#fff', borderRadius: 20, padding: 16, borderWidth: 1, borderColor: '#ecefe8', gap: 10 },
  fieldLabel: { color: '#707b8b', fontWeight: '700', fontSize: 13 },
  selectorRow: { height: 46, borderRadius: 12, backgroundColor: '#f6f7f4', borderWidth: 1, borderColor: '#eaede7', paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  selectorText: { color: '#2c3443', fontWeight: '600' },
  formCategoryChip: { borderRadius: 12, backgroundColor: '#eff2ee', paddingHorizontal: 12, paddingVertical: 8 },
  formCategoryChipActive: { backgroundColor: '#356f2d' },
  formCategoryChipText: { color: '#667284', fontWeight: '700' },
  formCategoryChipTextActive: { color: '#fff' },
  reportInput: { minHeight: 94, borderRadius: 14, borderWidth: 1, borderColor: '#e7ece5', backgroundColor: '#f8f9f7', paddingHorizontal: 14, paddingVertical: 12, color: '#202838', textAlignVertical: 'top' },
  captureButton: { borderRadius: 16, borderWidth: 1, borderStyle: 'dashed', borderColor: '#b8c8b0', minHeight: 52, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 10 },
  captureButtonText: { color: '#356f2d', fontWeight: '800' },
  capturedPreview: { width: 88, height: 88, borderRadius: 16 },
  submitButton: { backgroundColor: '#356f2d', minHeight: 52, borderRadius: 18, alignItems: 'center', justifyContent: 'center', marginTop: 4 },
  submitButtonText: { color: '#fff', fontWeight: '800', fontSize: 16 },
  nearbyPromptCard: { backgroundColor: '#edf3ed', borderRadius: 20, padding: 16, borderWidth: 1, borderColor: '#e3e9e2', flexDirection: 'row', alignItems: 'center', gap: 12 },
  nearbyPromptTitle: { color: '#2d3443', fontSize: 18, fontWeight: '800' },
  nearbyPromptText: { color: '#7d8796', marginTop: 4 },
  smallPillButton: { backgroundColor: '#fff', paddingHorizontal: 14, paddingVertical: 12, borderRadius: 14 },
  smallPillText: { color: '#2d3443', fontWeight: '800' },
  nearbyIssueCard: { backgroundColor: '#fff', borderRadius: 18, borderWidth: 1, borderColor: '#ecefe8', padding: 12, flexDirection: 'row', gap: 10, alignItems: 'center' },
  nearbyIssueImage: { width: 76, height: 76, borderRadius: 14 },
  nearbyStatus: { color: '#5e8f4f', fontSize: 11, fontWeight: '800' },
  nearbyTitle: { color: '#202838', fontSize: 18, fontWeight: '800', marginTop: 2 },
  nearbyMeta: { color: '#6e7b8e', marginTop: 2 },
  reactionRow: { flexDirection: 'row', gap: 10, marginTop: 8 },
  reactionText: { color: '#8f98a7', fontWeight: '700' },
  notificationsTitle: { fontSize: 26, fontWeight: '800', color: '#1c2433' },
  notificationSubText: { color: '#8f98a5', marginTop: -6, marginBottom: 2 },
  filterTabs: { flexDirection: 'row', gap: 18, marginBottom: 4 },
  alertTab: { paddingBottom: 8 },
  alertTabActive: { borderBottomWidth: 2, borderBottomColor: '#2f6b2f' },
  alertTabText: { color: '#8c97a7', fontWeight: '700' },
  alertTabTextActive: { color: '#1c2433' },
  notificationCard: { backgroundColor: '#fff', borderRadius: 20, borderWidth: 1, borderColor: '#ecefe8', padding: 14, flexDirection: 'row', gap: 12 },
  notificationCardUnread: { borderLeftWidth: 4, borderLeftColor: '#3d7d3d' },
  notificationIconWrap: { width: 36, height: 36, borderRadius: 18, backgroundColor: '#eef3ed', alignItems: 'center', justifyContent: 'center' },
  notificationTitle: { color: '#212938', fontWeight: '800', fontSize: 18, flex: 1 },
  notificationTime: { color: '#9aa4b2', fontSize: 12, fontWeight: '700' },
  notificationBody: { color: '#6b7687', marginTop: 4, lineHeight: 20 },
  recentAreaCard: { height: 160, borderRadius: 22, overflow: 'hidden' },
  recentAreaImage: { width: '100%', height: '100%', position: 'absolute' },
  recentAreaOverlay: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(20, 25, 35, 0.35)' },
  recentAreaContent: { flex: 1, justifyContent: 'flex-end', padding: 16 },
  recentAreaTitle: { color: '#fff', fontSize: 20, fontWeight: '800' },
  recentAreaText: { color: '#d5dce6', marginTop: 4 },
  profileHeroCard: { backgroundColor: '#fff', borderRadius: 20, borderWidth: 1, borderColor: '#ecefe8', padding: 16, flexDirection: 'row', gap: 14, alignItems: 'center' },
  profileAvatar: { width: 58, height: 58, borderRadius: 29, backgroundColor: '#356f2d', alignItems: 'center', justifyContent: 'center' },
  profileAvatarText: { color: '#fff', fontSize: 24, fontWeight: '800' },
  profileName: { color: '#1f2736', fontSize: 22, fontWeight: '800' },
  profileRole: { color: '#6e798a', marginTop: 4 },
  adminQueueCard: { borderRadius: 16, borderWidth: 1, borderColor: '#e9ece7', backgroundColor: '#fafbf9', padding: 12, gap: 10 },
  adminIssueTitle: { color: '#1c2433', fontWeight: '800', fontSize: 17 },
  adminIssueMeta: { color: '#7c8798', marginTop: 4 },
  actionPill: { backgroundColor: '#356f2d', borderRadius: 14, paddingHorizontal: 12, paddingVertical: 10 },
  actionPillSubtle: { backgroundColor: '#eef2ed' },
  actionPillText: { color: '#fff', fontWeight: '800' },
  actionPillTextSubtle: { color: '#5f6c7b' },
  pendingBadge: { backgroundColor: '#eef3eb', borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10 },
  pendingBadgeText: { color: '#55734a', fontWeight: '700' },
  logoutButton: { backgroundColor: '#1f2736', minHeight: 50, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  logoutButtonText: { color: '#fff', fontWeight: '800', fontSize: 16 },
  bottomNavShell: { position: 'absolute', left: 0, right: 0, bottom: 14, alignItems: 'center' },
  bottomNav: {
    width: '92%',
    height: 72,
    borderRadius: 28,
    backgroundColor: '#232a3b',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    shadowColor: '#141824',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.18,
    shadowRadius: 20,
    elevation: 10,
  },
  navItem: { width: 58, alignItems: 'center', gap: 4 },
  navText: { color: '#98a2b2', fontSize: 11, fontWeight: '700' },
  navTextActive: { color: '#68b868' },
  centerFab: { width: 58, height: 58, borderRadius: 29, backgroundColor: '#356f2d', alignItems: 'center', justifyContent: 'center', marginTop: -30, borderWidth: 4, borderColor: '#f5f6f2' },
  mapCard: { backgroundColor: '#fff', borderRadius: 24, overflow: 'hidden', minHeight: 420, borderWidth: 1, borderColor: '#ecefe8' },
  mapImage: { width: '100%', height: 290 },
  mapPin: { position: 'absolute', top: 138, left: '48%', marginLeft: -14 },
  mapBubble: { position: 'absolute', top: 100, left: '26%', backgroundColor: '#356f2d', borderRadius: 16, paddingHorizontal: 12, paddingVertical: 8 },
  mapBubbleText: { color: '#fff', fontWeight: '800', fontSize: 12 },
  mapFloatingButton: { position: 'absolute', right: 16, top: 240, width: 42, height: 42, borderRadius: 21, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center' },
  distancePanel: { padding: 18, gap: 14 },
  distanceText: { color: '#356f2d', fontSize: 22, fontWeight: '800' },
  directionsButton: { minHeight: 52, backgroundColor: '#356f2d', borderRadius: 18, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 10 },
  directionsText: { color: '#fff', fontWeight: '800', fontSize: 16 },
  activeBadge: { backgroundColor: '#356f2d', borderRadius: 12, paddingHorizontal: 10, paddingVertical: 5 },
  activeBadgeText: { color: '#fff', fontSize: 11, fontWeight: '800' },
  detailPanel: { backgroundColor: '#fff', borderRadius: 20, borderWidth: 1, borderColor: '#ecefe8', padding: 16, gap: 10 },
  detailLabel: { color: '#7e8897', fontWeight: '800', letterSpacing: 1.1, fontSize: 11 },
  detailTitle: { color: '#202838', fontWeight: '800', fontSize: 24 },
  detailDescription: { color: '#5c6778', lineHeight: 22, fontSize: 15 },
  detailImage: { width: '100%', height: 180, borderRadius: 16 },
  detailFooterRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  detailActions: { flexDirection: 'row', gap: 10 },
});
