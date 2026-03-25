import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Modal,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import * as ImagePicker from 'expo-image-picker';
import * as Location from 'expo-location';
import AsyncStorage from '@react-native-async-storage/async-storage';
import seedData from './db.json';

const STORAGE_KEY = 'crowd-source-issue-db';
const NEARBY_RADIUS_KM = 5;
const issueStatusOrder = ['open', 'in_progress', 'resolved', 'completed'];
const categoryOptions = ['Road', 'Water', 'Electricity', 'Sanitation', 'Public Safety', 'Other'];

function createId(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function formatDate(value) {
  if (!value) {
    return 'Not available';
  }

  return new Date(value).toLocaleString();
}

function cloneSeed() {
  return JSON.parse(JSON.stringify(seedData));
}

function getDistanceKm(a, b) {
  if (!a || !b) {
    return Number.POSITIVE_INFINITY;
  }

  const toRad = (deg) => (deg * Math.PI) / 180;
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

function createNotification(userId, issueId, title, message) {
  return {
    id: createId('notification'),
    userId,
    issueId,
    title,
    message,
    read: false,
    createdAt: new Date().toISOString(),
  };
}

function finalizeEligibleIssues(data) {
  const now = Date.now();
  const notifications = [...data.notifications];

  const issues = data.issues.map((issue) => {
    if (
      issue.status === 'resolved' &&
      issue.reporterConfirmed &&
      issue.validationEndsAt &&
      new Date(issue.validationEndsAt).getTime() <= now &&
      (!issue.reactions?.dislikeBy || issue.reactions.dislikeBy.length === 0)
    ) {
      notifications.push(
        createNotification(
          issue.reporterId,
          issue.id,
          'Issue completed',
          `${issue.title} has completed the 7-day validation window and is now marked completed.`
        )
      );

      return {
        ...issue,
        status: 'completed',
        updatedAt: new Date().toISOString(),
      };
    }

    return issue;
  });

  return {
    ...data,
    issues,
    notifications,
  };
}

async function loadDatabase() {
  const raw = await AsyncStorage.getItem(STORAGE_KEY);
  const parsed = raw ? JSON.parse(raw) : cloneSeed();
  const finalized = finalizeEligibleIssues(parsed);
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(finalized));
  return finalized;
}

async function saveDatabase(data) {
  const finalized = finalizeEligibleIssues(data);
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(finalized));
  return finalized;
}

export default function App() {
  const [db, setDb] = useState(null);
  const [currentUserId, setCurrentUserId] = useState('user-1');
  const [currentLocation, setCurrentLocation] = useState(null);
  const [activeTab, setActiveTab] = useState('dashboard');
  const [selectedIssueId, setSelectedIssueId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [reportForm, setReportForm] = useState({
    title: '',
    description: '',
    category: 'Road',
    media: [],
  });
  const [adminResolutionDrafts, setAdminResolutionDrafts] = useState({});

  useEffect(() => {
    initialize();
  }, []);

  const currentUser = useMemo(
    () => db?.users.find((user) => user.id === currentUserId) || null,
    [db, currentUserId]
  );

  const selectedIssue = useMemo(() => {
    if (!db || !selectedIssueId) {
      return null;
    }

    return db.issues.find((issue) => issue.id === selectedIssueId) || null;
  }, [db, selectedIssueId]);

  const unreadNotifications = useMemo(() => {
    if (!db || !currentUser) {
      return [];
    }

    return db.notifications.filter(
      (notification) => notification.userId === currentUser.id && !notification.read
    );
  }, [db, currentUser]);

  const userIssues = useMemo(() => {
    if (!db || !currentUser) {
      return [];
    }

    if (currentUser.role === 'admin') {
      return db.issues;
    }

    return db.issues.filter((issue) => issue.reporterId === currentUser.id);
  }, [db, currentUser]);

  const nearbyResolvedIssues = useMemo(() => {
    if (!db || !currentLocation) {
      return [];
    }

    return db.issues.filter((issue) => {
      const visible = issue.status === 'resolved' || issue.status === 'completed';
      return visible && getDistanceKm(currentLocation, issue.location) <= NEARBY_RADIUS_KM;
    });
  }, [db, currentLocation]);

  useEffect(() => {
    if (db && currentUser) {
      refreshLocation(currentUser);
    }
  }, [currentUserId, db]);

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

  async function refreshLocation(user = currentUser) {
    if (!user || user.role !== 'user') {
      setCurrentLocation(null);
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

  async function pickMediaForReport() {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();

    if (!permission.granted) {
      Alert.alert('Permission needed', 'Please allow media library access.');
      return;
    }

    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.All,
      allowsMultipleSelection: true,
      quality: 0.7,
      videoMaxDuration: 30,
    });

    if (result.canceled) {
      return;
    }

    const picked = result.assets.map((asset) => ({
      id: createId('media'),
      uri: asset.uri,
      type: asset.type === 'video' ? 'video' : 'image',
      fileName: asset.fileName || asset.uri.split('/').pop(),
    }));

    setReportForm((prev) => ({
      ...prev,
      media: [...prev.media, ...picked],
    }));
  }

  async function submitIssue() {
    if (!reportForm.title.trim() || !reportForm.description.trim()) {
      Alert.alert('Missing details', 'Please provide a title and description.');
      return;
    }

    if (!currentLocation || !currentUser) {
      Alert.alert('Location missing', 'We need your location to report an issue.');
      return;
    }

    const nowIso = new Date().toISOString();
    const issue = {
      id: createId('issue'),
      title: reportForm.title.trim(),
      description: reportForm.description.trim(),
      category: reportForm.category,
      status: 'open',
      reporterId: currentUser.id,
      createdAt: nowIso,
      updatedAt: nowIso,
      location: {
        latitude: currentLocation.latitude,
        longitude: currentLocation.longitude,
        address: `Lat ${currentLocation.latitude.toFixed(5)}, Lng ${currentLocation.longitude.toFixed(5)}`,
      },
      reportMedia: reportForm.media,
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
      issues: [issue, ...data.issues],
    }));

    setReportForm({
      title: '',
      description: '',
      category: 'Road',
      media: [],
    });
    setActiveTab('my-issues');
    Alert.alert('Issue submitted', 'Your issue has been added for admin review.');
  }

  async function updateIssueStatus(issueId, status) {
    await persist((data) => ({
      ...data,
      issues: data.issues.map((issue) =>
        issue.id === issueId
          ? {
              ...issue,
              status,
              updatedAt: new Date().toISOString(),
            }
          : issue
      ),
    }));
  }

  async function addResolutionMedia(issueId) {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();

    if (!permission.granted) {
      Alert.alert('Permission needed', 'Please allow media library access.');
      return;
    }

    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.All,
      allowsMultipleSelection: true,
      quality: 0.7,
      videoMaxDuration: 30,
    });

    if (result.canceled) {
      return;
    }

    const picked = result.assets.map((asset) => ({
      id: createId('resolution-media'),
      uri: asset.uri,
      type: asset.type === 'video' ? 'video' : 'image',
      fileName: asset.fileName || asset.uri.split('/').pop(),
    }));

    setAdminResolutionDrafts((prev) => ({
      ...prev,
      [issueId]: [...(prev[issueId] || []), ...picked],
    }));
  }

  async function resolveIssue(issue) {
    const resolutionMedia = adminResolutionDrafts[issue.id] || [];

    if (resolutionMedia.length === 0) {
      Alert.alert('Proof needed', 'Please upload at least one image or video of the resolved site.');
      return;
    }

    const nowIso = new Date().toISOString();
    const validationEnd = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

    await persist((data) => ({
      ...data,
      issues: data.issues.map((item) =>
        item.id === issue.id
          ? {
              ...item,
              status: 'resolved',
              resolutionMedia,
              resolvedAt: nowIso,
              validationEndsAt: validationEnd,
              updatedAt: nowIso,
              reporterConfirmed: false,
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
          'Issue resolved',
          `${issue.title} was marked resolved. Please review the uploaded proof and confirm it.`
        ),
        ...data.notifications,
      ],
    }));

    setAdminResolutionDrafts((prev) => ({
      ...prev,
      [issue.id]: [],
    }));
  }

  async function confirmResolution(issue) {
    await persist((data) => ({
      ...data,
      issues: data.issues.map((item) =>
        item.id === issue.id
          ? {
              ...item,
              reporterConfirmed: true,
              updatedAt: new Date().toISOString(),
            }
          : item
      ),
      notifications: [
        createNotification(
          issue.reporterId,
          issue.id,
          'Confirmation recorded',
          `Your confirmation for ${issue.title} has been saved. It will complete after 7 days if there are no dislikes.`
        ),
        ...data.notifications,
      ],
    }));
  }

  async function markNotificationsRead() {
    if (!currentUser) {
      return;
    }

    await persist((data) => ({
      ...data,
      notifications: data.notifications.map((notification) =>
        notification.userId === currentUser.id
          ? {
              ...notification,
              read: true,
            }
          : notification
      ),
    }));
  }

  async function reactToIssue(issue, reactionType) {
    if (!currentUser || currentUser.role !== 'user') {
      return;
    }

    if (!currentLocation || getDistanceKm(currentLocation, issue.location) > NEARBY_RADIUS_KM) {
      Alert.alert('Not nearby', 'Only users near the issue location can react during validation.');
      return;
    }

    if (issue.reporterId === currentUser.id && reactionType === 'dislike') {
      Alert.alert('Use confirmation', 'As the reporter, please use the confirm action for your issue.');
      return;
    }

    await persist((data) => {
      const notifications = [...data.notifications];

      const issues = data.issues.map((item) => {
        if (item.id !== issue.id) {
          return item;
        }

        if (reactionType === 'dislike') {
          notifications.unshift(
            createNotification(
              item.reporterId,
              item.id,
              'Issue reopened',
              `${item.title} was disliked during validation and has been reopened for admin action.`
            )
          );

          return {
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
          };
        }

        const likeBy = Array.from(new Set([...(item.reactions?.likeBy || []), currentUser.id]));
        const dislikeBy = (item.reactions?.dislikeBy || []).filter((id) => id !== currentUser.id);

        return {
          ...item,
          updatedAt: new Date().toISOString(),
          reactions: {
            likeBy,
            dislikeBy,
          },
        };
      });

      return {
        ...data,
        issues,
        notifications,
      };
    });
  }

  async function resetStorage() {
    await AsyncStorage.removeItem(STORAGE_KEY);
    await initialize();
  }

  if (loading || !db || !currentUser) {
    return (
      <SafeAreaView style={styles.centered}>
        <ActivityIndicator size="large" color="#135d66" />
        <Text style={styles.loadingText}>Loading Crowd Source Issue Management...</Text>
      </SafeAreaView>
    );
  }

  const adminIssues = db.issues.slice().sort((a, b) => {
    return issueStatusOrder.indexOf(a.status) - issueStatusOrder.indexOf(b.status);
  });

  return (
    <SafeAreaView style={styles.safe}>
      <StatusBar style="dark" />
      <View style={styles.header}>
        <View>
          <Text style={styles.brand}>Crowd Source Issue Management</Text>
          <Text style={styles.subBrand}>
            {currentUser.role === 'admin' ? 'Admin console' : 'Citizen portal'} for {currentUser.name}
          </Text>
        </View>
        <Pressable style={styles.ghostButton} onPress={resetStorage}>
          <Text style={styles.ghostButtonText}>Reset demo</Text>
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={styles.page}>
        <Card>
          <Text style={styles.sectionTitle}>Session</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            <View style={styles.row}>
              {db.users.map((user) => (
                <Pressable
                  key={user.id}
                  onPress={() => {
                    setCurrentUserId(user.id);
                    setActiveTab(user.role === 'admin' ? 'admin' : 'dashboard');
                  }}
                  style={[styles.userChip, user.id === currentUserId && styles.userChipActive]}
                >
                  <Text
                    style={[
                      styles.userChipText,
                      user.id === currentUserId && styles.userChipTextActive,
                    ]}
                  >
                    {user.name} ({user.role})
                  </Text>
                </Pressable>
              ))}
            </View>
          </ScrollView>
          {currentUser.role === 'user' ? (
            <Text style={styles.caption}>
              Current location:{' '}
              {currentLocation
                ? `${currentLocation.latitude.toFixed(5)}, ${currentLocation.longitude.toFixed(5)}`
                : 'Unavailable'}
            </Text>
          ) : null}
        </Card>

        {currentUser.role === 'user' ? renderUserView() : renderAdminView(adminIssues)}
      </ScrollView>

      <Modal visible={Boolean(selectedIssue)} animationType="slide" onRequestClose={() => setSelectedIssueId(null)}>
        <SafeAreaView style={styles.modalPage}>
          <ScrollView contentContainerStyle={styles.modalContent}>
            {selectedIssue ? (
              <>
                <View style={styles.spaceBetween}>
                  <Text style={styles.modalTitle}>{selectedIssue.title}</Text>
                  <Pressable onPress={() => setSelectedIssueId(null)}>
                    <Text style={styles.linkText}>Close</Text>
                  </Pressable>
                </View>
                <StatusPill status={selectedIssue.status} />
                <Text style={styles.detailText}>{selectedIssue.description}</Text>
                <Text style={styles.caption}>Category: {selectedIssue.category}</Text>
                <Text style={styles.caption}>Location: {selectedIssue.location.address}</Text>
                <Text style={styles.caption}>Created: {formatDate(selectedIssue.createdAt)}</Text>
                <Text style={styles.caption}>
                  Reporter confirmed: {selectedIssue.reporterConfirmed ? 'Yes' : 'No'}
                </Text>
                <Text style={styles.caption}>
                  Likes: {selectedIssue.reactions.likeBy.length} | Dislikes: {selectedIssue.reactions.dislikeBy.length}
                </Text>
                <Text style={styles.sectionTitle}>Reported media</Text>
                <MediaStrip media={selectedIssue.reportMedia} />
                <Text style={styles.sectionTitle}>Resolution media</Text>
                <MediaStrip
                  media={selectedIssue.resolutionMedia}
                  emptyText="No resolution media uploaded yet."
                />
              </>
            ) : null}
          </ScrollView>
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
  
  function renderUserView() {
    return (
      <>
        <View style={styles.tabRow}>
          <TabButton label="Dashboard" active={activeTab === 'dashboard'} onPress={() => setActiveTab('dashboard')} />
          <TabButton label="Report Issue" active={activeTab === 'report'} onPress={() => setActiveTab('report')} />
          <TabButton label="My Issues" active={activeTab === 'my-issues'} onPress={() => setActiveTab('my-issues')} />
          <TabButton
            label={`Alerts ${unreadNotifications.length ? `(${unreadNotifications.length})` : ''}`}
            active={activeTab === 'notifications'}
            onPress={() => setActiveTab('notifications')}
          />
        </View>

        {activeTab === 'dashboard' ? (
          <>
            <Card>
              <Text style={styles.sectionTitle}>Resolved issues near you</Text>
              <Text style={styles.caption}>
                Citizens within {NEARBY_RADIUS_KM} km can review resolved issues during the 7-day validation window.
              </Text>
              {nearbyResolvedIssues.length === 0 ? (
                <EmptyState text="No resolved or completed issues are currently near your location." />
              ) : (
                nearbyResolvedIssues.map((issue) => (
                  <IssueCard
                    key={issue.id}
                    issue={issue}
                    onOpen={() => setSelectedIssueId(issue.id)}
                    footer={
                      issue.status === 'resolved' ? (
                        <View style={styles.row}>
                          <ActionButton label={`Like (${issue.reactions.likeBy.length})`} onPress={() => reactToIssue(issue, 'like')} />
                          <ActionButton danger label="Dislike / Reopen" onPress={() => reactToIssue(issue, 'dislike')} />
                        </View>
                      ) : (
                        <Text style={styles.successText}>Completed after community validation.</Text>
                      )
                    }
                  />
                ))
              )}
            </Card>

            <Card>
              <Text style={styles.sectionTitle}>Your latest reports</Text>
              {userIssues.length === 0 ? (
                <EmptyState text="You have not reported any issues yet." />
              ) : (
                userIssues.slice(0, 3).map((issue) => (
                  <IssueCard key={issue.id} issue={issue} onOpen={() => setSelectedIssueId(issue.id)} />
                ))
              )}
            </Card>
          </>
        ) : null}

        {activeTab === 'report' ? (
          <Card>
            <Text style={styles.sectionTitle}>Report a new civic issue</Text>
            <Input label="Title" value={reportForm.title} onChangeText={(text) => setReportForm((prev) => ({ ...prev, title: text }))} />
            <Input
              label="Description"
              value={reportForm.description}
              multiline
              onChangeText={(text) => setReportForm((prev) => ({ ...prev, description: text }))}
            />
            <Text style={styles.inputLabel}>Category</Text>
            <View style={styles.rowWrap}>
              {categoryOptions.map((category) => (
                <Pressable
                  key={category}
                  onPress={() => setReportForm((prev) => ({ ...prev, category }))}
                  style={[styles.userChip, reportForm.category === category && styles.userChipActive]}
                >
                  <Text style={[styles.userChipText, reportForm.category === category && styles.userChipTextActive]}>
                    {category}
                  </Text>
                </Pressable>
              ))}
            </View>
            <Text style={styles.caption}>
              Coordinates are captured automatically from the location API when you submit.
            </Text>
            <View style={styles.row}>
              <ActionButton label="Add image/video" onPress={pickMediaForReport} />
              <ActionButton label="Refresh location" onPress={() => refreshLocation(currentUser)} />
            </View>
            <MediaStrip media={reportForm.media} />
            <Pressable style={styles.primaryButton} onPress={submitIssue}>
              <Text style={styles.primaryButtonText}>Submit issue</Text>
            </Pressable>
          </Card>
        ) : null}

        {activeTab === 'my-issues' ? (
          <Card>
            <Text style={styles.sectionTitle}>My issues</Text>
            {userIssues.length === 0 ? (
              <EmptyState text="No issues reported yet." />
            ) : (
              userIssues.map((issue) => (
                <IssueCard
                  key={issue.id}
                  issue={issue}
                  onOpen={() => setSelectedIssueId(issue.id)}
                  footer={
                    issue.status === 'resolved' && !issue.reporterConfirmed ? (
                      <ActionButton label="Confirm resolved" onPress={() => confirmResolution(issue)} />
                    ) : issue.status === 'resolved' && issue.reporterConfirmed ? (
                      <Text style={styles.successText}>
                        Confirmation received. Waiting for the 7-day validation window to finish.
                      </Text>
                    ) : null
                  }
                />
              ))
            )}
          </Card>
        ) : null}

        {activeTab === 'notifications' ? (
          <Card>
            <View style={styles.spaceBetween}>
              <Text style={styles.sectionTitle}>Notifications</Text>
              <Pressable onPress={markNotificationsRead}>
                <Text style={styles.linkText}>Mark all read</Text>
              </Pressable>
            </View>
            {db.notifications.filter((item) => item.userId === currentUser.id).length === 0 ? (
              <EmptyState text="No notifications yet." />
            ) : (
              db.notifications
                .filter((item) => item.userId === currentUser.id)
                .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
                .map((item) => (
                  <View key={item.id} style={[styles.notificationCard, !item.read && styles.notificationUnread]}>
                    <Text style={styles.notificationTitle}>{item.title}</Text>
                    <Text style={styles.notificationText}>{item.message}</Text>
                    <Text style={styles.caption}>{formatDate(item.createdAt)}</Text>
                  </View>
                ))
            )}
          </Card>
        ) : null}
      </>
    );
  }

  function renderAdminView(adminIssues) {
    return (
      <>
        <View style={styles.tabRow}>
          <TabButton label="Admin Queue" active={activeTab === 'admin'} onPress={() => setActiveTab('admin')} />
        </View>
        <Card>
          <Text style={styles.sectionTitle}>Reported issues</Text>
          {adminIssues.length === 0 ? (
            <EmptyState text="No issues in the system yet." />
          ) : (
            adminIssues.map((issue) => (
              <IssueCard
                key={issue.id}
                issue={issue}
                onOpen={() => setSelectedIssueId(issue.id)}
                footer={
                  <View>
                    {issue.status === 'open' ? (
                      <ActionButton label="Move to in progress" onPress={() => updateIssueStatus(issue.id, 'in_progress')} />
                    ) : null}
                    {issue.status === 'in_progress' ? (
                      <>
                        <View style={styles.row}>
                          <ActionButton label="Add proof" onPress={() => addResolutionMedia(issue.id)} />
                          <ActionButton label="Resolve issue" onPress={() => resolveIssue(issue)} />
                        </View>
                        <MediaStrip media={adminResolutionDrafts[issue.id] || []} />
                      </>
                    ) : null}
                    {issue.status === 'resolved' ? (
                      <Text style={styles.successText}>
                        Waiting for reporter confirmation and 7-day public validation until {formatDate(issue.validationEndsAt)}.
                      </Text>
                    ) : null}
                    {issue.status === 'completed' ? (
                      <Text style={styles.successText}>This issue finished validation and is now completed.</Text>
                    ) : null}
                  </View>
                }
              />
            ))
          )}
        </Card>
      </>
    );
  }
}

function TabButton({ label, active, onPress }) {
  return (
    <Pressable onPress={onPress} style={[styles.tabButton, active && styles.tabButtonActive]}>
      <Text style={[styles.tabButtonText, active && styles.tabButtonTextActive]}>{label}</Text>
    </Pressable>
  );
}

function Card({ children }) {
  return <View style={styles.card}>{children}</View>;
}

function Input({ label, multiline = false, ...props }) {
  return (
    <View style={styles.inputGroup}>
      <Text style={styles.inputLabel}>{label}</Text>
      <TextInput
        {...props}
        multiline={multiline}
        style={[styles.input, multiline && styles.inputMultiline]}
        placeholderTextColor="#6f7c80"
      />
    </View>
  );
}

function EmptyState({ text }) {
  return <Text style={styles.emptyText}>{text}</Text>;
}

function ActionButton({ label, onPress, danger = false }) {
  return (
    <Pressable onPress={onPress} style={[styles.actionButton, danger && styles.dangerButton]}>
      <Text style={[styles.actionButtonText, danger && styles.dangerButtonText]}>{label}</Text>
    </Pressable>
  );
}

function StatusPill({ status }) {
  return (
    <View style={[styles.statusPill, styles[`status_${status}`]]}>
      <Text style={styles.statusText}>{status.replace('_', ' ')}</Text>
    </View>
  );
}

function MediaStrip({ media, emptyText = 'No media attached.' }) {
  if (!media || media.length === 0) {
    return <Text style={styles.emptyText}>{emptyText}</Text>;
  }

  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.mediaStrip}>
      <View style={styles.row}>
        {media.map((item) => (
          <View key={item.id} style={styles.mediaCard}>
            {item.type === 'image' ? (
              <Image source={{ uri: item.uri }} style={styles.mediaPreview} />
            ) : (
              <View style={[styles.mediaPreview, styles.videoPlaceholder]}>
                <Text style={styles.videoLabel}>VIDEO</Text>
              </View>
            )}
            <Text numberOfLines={1} style={styles.mediaName}>
              {item.fileName || item.type}
            </Text>
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

function IssueCard({ issue, onOpen, footer }) {
  return (
    <Pressable onPress={onOpen} style={styles.issueCard}>
      <View style={styles.spaceBetween}>
        <Text style={styles.issueTitle}>{issue.title}</Text>
        <StatusPill status={issue.status} />
      </View>
      <Text style={styles.issueMeta}>{issue.category}</Text>
      <Text numberOfLines={3} style={styles.issueDescription}>
        {issue.description}
      </Text>
      <Text style={styles.caption}>{issue.location.address}</Text>
      <Text style={styles.caption}>Updated: {formatDate(issue.updatedAt)}</Text>
      {footer ? <View style={styles.issueFooter}>{footer}</View> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: '#f2f5f1',
  },
  centered: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#f2f5f1',
  },
  loadingText: {
    marginTop: 12,
    color: '#24444a',
    fontSize: 16,
  },
  header: {
    paddingHorizontal: 20,
    paddingTop: 14,
    paddingBottom: 10,
    backgroundColor: '#dcefe6',
    borderBottomWidth: 1,
    borderBottomColor: '#c7dbd1',
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  brand: {
    fontSize: 20,
    fontWeight: '800',
    color: '#10363d',
    maxWidth: 260,
  },
  subBrand: {
    marginTop: 4,
    color: '#416068',
    fontSize: 14,
  },
  page: {
    padding: 16,
    gap: 16,
  },
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 18,
    padding: 16,
    borderWidth: 1,
    borderColor: '#d8e2dd',
    gap: 12,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: '#16353a',
  },
  row: {
    flexDirection: 'row',
    gap: 10,
    alignItems: 'center',
  },
  rowWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  spaceBetween: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
  },
  userChip: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 999,
    backgroundColor: '#edf4f1',
    borderWidth: 1,
    borderColor: '#cad8d0',
    marginRight: 10,
  },
  userChipActive: {
    backgroundColor: '#135d66',
    borderColor: '#135d66',
  },
  userChipText: {
    color: '#31545a',
    fontWeight: '600',
  },
  userChipTextActive: {
    color: '#ffffff',
  },
  caption: {
    color: '#587178',
    fontSize: 13,
    lineHeight: 18,
  },
  tabRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  tabButton: {
    backgroundColor: '#e8efe9',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  tabButtonActive: {
    backgroundColor: '#0e7490',
  },
  tabButtonText: {
    color: '#24444a',
    fontWeight: '700',
  },
  tabButtonTextActive: {
    color: '#ffffff',
  },
  primaryButton: {
    backgroundColor: '#135d66',
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: 'center',
  },
  primaryButtonText: {
    color: '#ffffff',
    fontWeight: '800',
    fontSize: 15,
  },
  ghostButton: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#9cb4a9',
  },
  ghostButtonText: {
    color: '#24444a',
    fontWeight: '700',
  },
  inputGroup: {
    gap: 8,
  },
  inputLabel: {
    color: '#26444a',
    fontWeight: '700',
  },
  input: {
    borderWidth: 1,
    borderColor: '#c9d7cf',
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 12,
    color: '#17343b',
    backgroundColor: '#f8fbf9',
  },
  inputMultiline: {
    minHeight: 110,
    textAlignVertical: 'top',
  },
  emptyText: {
    color: '#62757c',
    fontStyle: 'italic',
  },
  issueCard: {
    borderWidth: 1,
    borderColor: '#dce6e1',
    borderRadius: 16,
    padding: 14,
    gap: 8,
    backgroundColor: '#fcfefd',
  },
  issueTitle: {
    flex: 1,
    fontSize: 16,
    fontWeight: '800',
    color: '#13353a',
    paddingRight: 12,
  },
  issueMeta: {
    color: '#0e7490',
    fontWeight: '700',
  },
  issueDescription: {
    color: '#314d54',
    lineHeight: 20,
  },
  issueFooter: {
    marginTop: 6,
    gap: 10,
  },
  actionButton: {
    backgroundColor: '#daf0f3',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
  },
  actionButtonText: {
    color: '#135d66',
    fontWeight: '700',
  },
  dangerButton: {
    backgroundColor: '#ffe0de',
  },
  dangerButtonText: {
    color: '#b63f34',
  },
  statusPill: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  status_open: {
    backgroundColor: '#ffe7a1',
  },
  status_in_progress: {
    backgroundColor: '#bde7f5',
  },
  status_resolved: {
    backgroundColor: '#c9efd6',
  },
  status_completed: {
    backgroundColor: '#d7d2ff',
  },
  statusText: {
    textTransform: 'capitalize',
    fontWeight: '800',
    color: '#21434a',
  },
  mediaStrip: {
    minHeight: 118,
  },
  mediaCard: {
    width: 116,
    marginRight: 12,
  },
  mediaPreview: {
    width: 116,
    height: 88,
    borderRadius: 14,
    backgroundColor: '#d9e7e2',
  },
  mediaName: {
    marginTop: 6,
    color: '#425f65',
    fontSize: 12,
  },
  videoPlaceholder: {
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#28454c',
  },
  videoLabel: {
    color: '#ffffff',
    fontWeight: '800',
    letterSpacing: 1.2,
  },
  successText: {
    color: '#1d6d3a',
    fontWeight: '600',
    lineHeight: 20,
  },
  notificationCard: {
    borderRadius: 14,
    padding: 14,
    backgroundColor: '#f5fbf8',
    borderWidth: 1,
    borderColor: '#d8e6df',
    gap: 6,
  },
  notificationUnread: {
    backgroundColor: '#ecf8ff',
    borderColor: '#add7ef',
  },
  notificationTitle: {
    fontWeight: '800',
    color: '#17353a',
  },
  notificationText: {
    color: '#3c5960',
    lineHeight: 19,
  },
  linkText: {
    color: '#0e7490',
    fontWeight: '700',
  },
  modalPage: {
    flex: 1,
    backgroundColor: '#f3f7f4',
  },
  modalContent: {
    padding: 18,
    gap: 12,
  },
  modalTitle: {
    flex: 1,
    fontSize: 22,
    fontWeight: '800',
    color: '#17353a',
    paddingRight: 10,
  },
  detailText: {
    color: '#314d54',
    lineHeight: 22,
    fontSize: 15,
  },
});
