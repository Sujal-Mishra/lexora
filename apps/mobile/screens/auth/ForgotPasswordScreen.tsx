import React from "react";
import { SafeAreaView, View, Text, TouchableOpacity } from "react-native";
import { Colors } from "../../constants/theme";
import { Header } from "../../components/Header";

export const ForgotPasswordScreen: React.FC<{ onNavigateToLogin: () => void }> = ({ onNavigateToLogin }) => (
  <SafeAreaView style={{ flex: 1, backgroundColor: Colors.warmIvory }}>
    <Header title="Recover access" />
    <View style={{ padding: 24, gap: 16 }}>
      <Text style={{ fontSize: 24, fontWeight: "600" }}>Recover chambers access</Text>
      <Text style={{ lineHeight: 22 }}>Email recovery is currently unavailable. Contact your chambers administrator to reset your password.</Text>
      <TouchableOpacity onPress={onNavigateToLogin}><Text style={{ color: Colors.burntTerracotta }}>Return to sign in</Text></TouchableOpacity>
    </View>
  </SafeAreaView>
);
