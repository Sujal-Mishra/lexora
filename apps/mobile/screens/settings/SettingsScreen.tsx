import React, { useState } from "react";
import { SafeAreaView, ScrollView, View, Text, TextInput, TouchableOpacity } from "react-native";
import { Colors } from "../../constants/theme";
import { Header } from "../../components/Header";
import { authApi } from "../../services/authApi";
import { apiJson } from "../../services/http";

export const SettingsScreen: React.FC<{ onBack?: () => void; onSignOut: () => void }> = ({ onBack, onSignOut }) => {
  const user = authApi.getProfile();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const changePassword = async () => {
    if (!currentPassword || newPassword.length < 12 || newPassword.length > 128) {
      setError("Enter your current password and a new password of 12-128 characters.");
      return;
    }
    setError(""); setLoading(true);
    try {
      await apiJson("/auth/change-password", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }) });
      setCurrentPassword("");
      setNewPassword("");
      onSignOut();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to change password");
    } finally { setLoading(false); }
  };
  return <SafeAreaView style={{ flex: 1, backgroundColor: Colors.warmIvory }}>
    <Header title="Account settings" />
    <ScrollView contentContainerStyle={{ padding: 24, gap: 16 }}>
      {onBack && <TouchableOpacity onPress={onBack}><Text>Back</Text></TouchableOpacity>}
      <View style={{ gap: 5 }}>
        <Text style={{ fontSize: 24, fontWeight: "600" }}>{user?.name}</Text>
        <Text>{user?.email}</Text>
        <Text>{user?.designation || user?.role}</Text>
        <Text>{user?.chamber}</Text>
      </View>
      <Text style={{ fontSize: 18, fontWeight: "600" }}>Change password</Text>
      <TextInput style={{ borderWidth: 1, borderColor: Colors.border, padding: 12 }} secureTextEntry placeholder="Current password" value={currentPassword} onChangeText={setCurrentPassword} />
      <TextInput style={{ borderWidth: 1, borderColor: Colors.border, padding: 12 }} secureTextEntry placeholder="New password (12 characters minimum)" value={newPassword} onChangeText={setNewPassword} />
      {error ? <Text style={{ color: Colors.burntTerracotta }}>{error}</Text> : null}
      <TouchableOpacity disabled={loading} onPress={changePassword}><Text style={{ color: Colors.burntTerracotta }}>Change password</Text></TouchableOpacity>
      <TouchableOpacity onPress={onSignOut}><Text style={{ color: Colors.burntTerracotta, fontWeight: "600" }}>Sign out</Text></TouchableOpacity>
    </ScrollView>
  </SafeAreaView>;
};
